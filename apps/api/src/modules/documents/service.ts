import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { and, desc, eq, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import type { DocumentSummary, UploadResult } from '@di/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { db, schema, type Tx } from '../../database/client.js';
import { conflict, HttpError, notFound } from '../../lib/errors.js';
import { inspectUpload, storage } from './storage.js';

const { documents, documentVersions: versions, ingestionJobs, cleanupJobs, messages, messageSources, chunks } = schema;

export interface IncomingFile {
  tempPath: string;
  originalName: string;
}

/** Display name only (never used as a path): strip directories, control chars and odd symbols. */
export function sanitizeFilename(name: string): string {
  const base = path.basename(name.replace(/\\/g, '/'));
  let clean = base
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[^\p{L}\p{N} ._()\-]/gu, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  if (!clean || /^\.+$/.test(clean)) clean = 'document';
  if (!clean.toLowerCase().endsWith('.pdf')) clean = `${clean}.pdf`;
  return clean;
}

// ---------- Read models ----------

type DocRow = typeof documents.$inferSelect;
type VersionRow = typeof versions.$inferSelect;

function toSummary(doc: DocRow, version: VersionRow | null): DocumentSummary {
  return {
    id: doc.id,
    name: doc.name,
    status: doc.status,
    activeVersionId: doc.activeVersionId,
    cleanupPending: doc.status === 'DELETING',
    currentVersion: version
      ? {
          id: version.id,
          versionNumber: version.versionNumber,
          status: version.status,
          pageCount: version.pageCount,
          fileSize: version.fileSize,
          error: version.error,
          createdAt: version.createdAt.toISOString(),
        }
      : null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

const currentVersionJoin = sql`${versions.id} = coalesce(${documents.intendedVersionId}, ${documents.activeVersionId})`;

export async function listDocuments(userId: string): Promise<DocumentSummary[]> {
  const rows = await db
    .select({ doc: documents, version: versions })
    .from(documents)
    .leftJoin(versions, currentVersionJoin)
    .where(eq(documents.userId, userId))
    .orderBy(desc(documents.createdAt));
  return rows.map((r) => toSummary(r.doc, r.version));
}

export async function getDocument(userId: string, id: string, tx: Tx | typeof db = db): Promise<DocumentSummary> {
  const [row] = await tx
    .select({ doc: documents, version: versions })
    .from(documents)
    .leftJoin(versions, currentVersionJoin)
    .where(and(eq(documents.id, id), eq(documents.userId, userId)))
    .limit(1);
  if (!row) throw notFound('Document');
  return toSummary(row.doc, row.version);
}

/** Locks an owned document row; foreign and missing ids are indistinguishable (404). */
async function lockOwnedDocument(tx: Tx, userId: string, id: string): Promise<DocRow> {
  const [doc] = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.id, id), eq(documents.userId, userId)))
    .for('update');
  if (!doc) throw notFound('Document');
  return doc;
}

// ---------- Upload & replacement ----------

type Inspected = { checksum: string; size: number };

async function validateFile(file: IncomingFile): Promise<Inspected> {
  const info = await inspectUpload(file.tempPath);
  if (!info.isPdf) throw new HttpError(400, 'UNSUPPORTED_FILE', 'Only PDF files are supported');
  if (info.size === 0) throw new HttpError(400, 'EMPTY_FILE', 'The file is empty');
  return info;
}

async function discardTemp(file: IncomingFile) {
  await unlink(file.tempPath).catch(() => undefined);
}

async function findDuplicate(userId: string, checksum: string): Promise<string | null> {
  const [dup] = await db
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(versions, currentVersionJoin)
    .where(and(eq(documents.userId, userId), isNull(documents.deletedAt), eq(versions.checksum, checksum)))
    .limit(1);
  return dup?.id ?? null;
}

/**
 * Persists the file first, then creates document + version + job in one
 * transaction. If the transaction fails the stored file is removed; if the
 * process dies in between, the worker's orphan sweep removes it later.
 */
export async function acceptUpload(userId: string, file: IncomingFile): Promise<UploadResult> {
  const name = sanitizeFilename(file.originalName);
  let info: Inspected;
  try {
    info = await validateFile(file);
  } catch (err) {
    await discardTemp(file);
    if (err instanceof HttpError) return { filename: name, outcome: 'rejected', code: err.code, message: err.message };
    throw err;
  }
  const duplicateId = await findDuplicate(userId, info.checksum);
  if (duplicateId) {
    await discardTemp(file);
    return {
      filename: name,
      outcome: 'duplicate',
      existingDocumentId: duplicateId,
      message: 'You already uploaded an identical file.',
    };
  }
  const storageKey = await storage.commitTemp(file.tempPath);
  try {
    const documentId = await db.transaction(async (tx) => {
      const [doc] = await tx.insert(documents).values({ userId, name, status: 'UPLOADED' }).returning();
      const [version] = await tx
        .insert(versions)
        .values({
          documentId: doc!.id,
          versionNumber: 1,
          storageKey,
          checksum: info.checksum,
          mimeType: 'application/pdf',
          fileSize: info.size,
          status: 'UPLOADED',
        })
        .returning();
      await tx.update(documents).set({ intendedVersionId: version!.id }).where(eq(documents.id, doc!.id));
      await tx.insert(ingestionJobs).values({ versionId: version!.id, state: 'QUEUED', maxAttempts: env.JOB_MAX_ATTEMPTS });
      return doc!.id;
    });
    return { filename: name, outcome: 'accepted', document: await getDocument(userId, documentId) };
  } catch (err) {
    await storage.remove(storageKey).catch(() => undefined);
    throw err;
  }
}

/**
 * Explicit replacement. In one transaction: the new version becomes the intended
 * one, the document loses its active version (old content is immediately
 * ineligible for retrieval), old versions' jobs are cancelled, their chunks are
 * deleted, their files are queued for cleanup, and answers citing the document
 * are marked stale. A failed replacement never falls back to old content.
 */
export async function replaceDocument(userId: string, documentId: string, file: IncomingFile): Promise<DocumentSummary> {
  let info: Inspected;
  try {
    info = await validateFile(file);
  } catch (err) {
    await discardTemp(file);
    throw err;
  }
  const storageKey = await storage.commitTemp(file.tempPath);
  try {
    await db.transaction(async (tx) => {
      const doc = await lockOwnedDocument(tx, userId, documentId);
      if (doc.status === 'DELETING') throw conflict('DOCUMENT_DELETING', 'This document is being deleted');
      const existing = await tx.select().from(versions).where(eq(versions.documentId, doc.id));
      const current = existing.find((v) => v.id === (doc.intendedVersionId ?? doc.activeVersionId));
      if (current?.checksum === info.checksum) {
        throw conflict('DUPLICATE_VERSION', 'This file is identical to the current version');
      }
      const nextNumber = Math.max(0, ...existing.map((v) => v.versionNumber)) + 1;
      const [version] = await tx
        .insert(versions)
        .values({
          documentId: doc.id,
          versionNumber: nextNumber,
          storageKey,
          checksum: info.checksum,
          mimeType: 'application/pdf',
          fileSize: info.size,
          status: 'UPLOADED',
        })
        .returning();
      await tx
        .update(documents)
        .set({ intendedVersionId: version!.id, activeVersionId: null, status: 'UPLOADED', updatedAt: new Date() })
        .where(eq(documents.id, doc.id));
      await retireVersions(tx, doc.id, existing.map((v) => v.id));
      await markAnswersStale(tx, doc.id);
      await tx.insert(ingestionJobs).values({ versionId: version!.id, state: 'QUEUED', maxAttempts: env.JOB_MAX_ATTEMPTS });
    });
  } catch (err) {
    await storage.remove(storageKey).catch(() => undefined);
    throw err;
  }
  logger.info({ userId, documentId }, 'document replacement accepted');
  return getDocument(userId, documentId);
}

/** Old versions: cancel jobs, delete chunks, queue file cleanup, keep only metadata rows. */
async function retireVersions(tx: Tx, documentId: string, versionIds: string[]) {
  if (!versionIds.length) return;
  await tx
    .update(ingestionJobs)
    .set({ state: 'CANCELLED', updatedAt: new Date() })
    .where(and(inArray(ingestionJobs.versionId, versionIds), inArray(ingestionJobs.state, ['QUEUED', 'RUNNING'])));
  await tx.delete(chunks).where(inArray(chunks.versionId, versionIds));
  await tx
    .update(versions)
    .set({ status: 'SUPERSEDED', updatedAt: new Date() })
    .where(and(inArray(versions.id, versionIds), ne(versions.status, 'SUPERSEDED')));
  const keys = await tx.select({ key: versions.storageKey }).from(versions).where(inArray(versions.id, versionIds));
  if (keys.length) {
    await tx
      .insert(cleanupJobs)
      .values(keys.map((k) => ({ storageKey: k.key, documentId })))
      .onConflictDoNothing({ target: cleanupJobs.storageKey });
  }
}

async function markAnswersStale(tx: Tx, documentId: string) {
  await tx
    .update(messages)
    .set({ sourceStatus: 'STALE' })
    .where(
      and(
        eq(messages.sourceStatus, 'CURRENT'),
        inArray(messages.id, tx.select({ id: messageSources.messageId }).from(messageSources).where(eq(messageSources.documentId, documentId))),
      ),
    );
}

export async function retryDocument(userId: string, documentId: string): Promise<DocumentSummary> {
  await db.transaction(async (tx) => {
    const doc = await lockOwnedDocument(tx, userId, documentId);
    if (doc.status !== 'FAILED' || !doc.intendedVersionId) {
      throw conflict('NOT_RETRYABLE', 'Only failed documents can be retried');
    }
    await tx
      .update(versions)
      .set({ status: 'UPLOADED', error: null, updatedAt: new Date() })
      .where(eq(versions.id, doc.intendedVersionId));
    await tx.update(documents).set({ status: 'UPLOADED', updatedAt: new Date() }).where(eq(documents.id, doc.id));
    await tx
      .insert(ingestionJobs)
      .values({ versionId: doc.intendedVersionId, state: 'QUEUED', maxAttempts: env.JOB_MAX_ATTEMPTS });
  });
  return getDocument(userId, documentId);
}

// ---------- Deletion ----------

/**
 * Deletion request. One transaction makes the document unreachable (status
 * DELETING, no active/intended version), cancels jobs, deletes all chunks
 * (vectors + keyword index), removes the content of every answer that cited it
 * (including answers that also cited other documents) and queues durable file
 * cleanup. The row is hard-deleted by the worker only after every file is gone.
 */
export async function deleteDocument(userId: string, documentId: string): Promise<DocumentSummary> {
  await db.transaction(async (tx) => {
    const doc = await lockOwnedDocument(tx, userId, documentId);
    if (doc.status === 'DELETING') return; // idempotent
    await tx
      .update(documents)
      .set({ status: 'DELETING', deletedAt: new Date(), activeVersionId: null, intendedVersionId: null, updatedAt: new Date() })
      .where(eq(documents.id, doc.id));
    const all = await tx.select({ id: versions.id }).from(versions).where(eq(versions.documentId, doc.id));
    await retireVersions(tx, doc.id, all.map((v) => v.id));
    await removeDependentAnswers(tx, doc.id);
  });
  logger.info({ userId, documentId }, 'document deletion accepted');
  return getDocument(userId, documentId);
}

async function removeDependentAnswers(tx: Tx, documentId: string) {
  const affected = await tx
    .selectDistinct({ id: messageSources.messageId })
    .from(messageSources)
    .where(eq(messageSources.documentId, documentId));
  const ids = affected.map((a) => a.id);
  if (!ids.length) return;
  await tx
    .update(messages)
    .set({ content: null, sourceStatus: 'REMOVED', insufficientEvidence: false })
    .where(inArray(messages.id, ids));
  await tx.delete(messageSources).where(inArray(messageSources.messageId, ids));
}

// ---------- File access ----------

/**
 * Streams the current PDF of an owned, non-deleted document: the active version,
 * or the version being processed if none is active. Requests for any other
 * (superseded) version are 404.
 */
export async function openCurrentFile(userId: string, documentId: string, versionId?: string) {
  const [row] = await db
    .select({ doc: documents, version: versions })
    .from(documents)
    .innerJoin(versions, sql`${versions.id} = coalesce(${documents.activeVersionId}, ${documents.intendedVersionId})`)
    .where(and(eq(documents.id, documentId), eq(documents.userId, userId), isNull(documents.deletedAt), notInArray(documents.status, ['DELETING'])))
    .limit(1);
  if (!row || (versionId && versionId !== row.version.id)) throw notFound('Document');
  return { stream: storage.stream(row.version.storageKey), name: row.doc.name, size: row.version.fileSize };
}
