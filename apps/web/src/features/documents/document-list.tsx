'use client';

import type { DocumentStatus, DocumentSummary, UploadResult } from '@di/shared';
import { clsx } from 'clsx';
import { Eye, FileText, RefreshCw, RotateCcw, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Alert, Button, Spinner } from '@/components/ui';
import { useDelete, useDocuments, useReplace, useRetry, useUpload } from './hooks';

const STATUS_STYLE: Record<DocumentStatus, string> = {
  UPLOADED: 'bg-slate-100 text-slate-700',
  PROCESSING: 'bg-blue-100 text-blue-800',
  READY: 'bg-green-100 text-green-800',
  FAILED: 'bg-red-100 text-red-800',
  DELETING: 'bg-amber-100 text-amber-900',
};

function StatusBadge({ doc }: { doc: DocumentSummary }) {
  const label = doc.status === 'DELETING' ? 'Deleting (cleanup pending)' : doc.status.charAt(0) + doc.status.slice(1).toLowerCase();
  return (
    <span className={clsx('inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium', STATUS_STYLE[doc.status])}>
      {(doc.status === 'PROCESSING' || doc.status === 'UPLOADED') && <Spinner className="h-3 w-3" label="Processing" />}
      {label}
    </span>
  );
}

function describeUpload(r: UploadResult): string | null {
  if (r.outcome === 'accepted') return null;
  return `${r.filename}: ${r.message}`;
}

export function DocumentList({
  selected,
  onToggle,
  onPreview,
}: {
  selected: Set<string>;
  onToggle: (id: string) => void;
  onPreview: (doc: DocumentSummary) => void;
}) {
  const docs = useDocuments();
  const upload = useUpload();
  const replace = useReplace();
  const retry = useRetry();
  const remove = useDelete();
  const uploadInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const [replaceTarget, setReplaceTarget] = useState<DocumentSummary | null>(null);
  const [notice, setNotice] = useState<string[]>([]);

  const mutationError = [upload, replace, retry, remove].find((m) => m.error)?.error;

  return (
    <section aria-labelledby="docs-heading" className="flex min-h-0 flex-col gap-2">
      <div className="flex items-center justify-between">
        <h2 id="docs-heading" className="text-sm font-semibold text-slate-700">Documents</h2>
        <Button size="sm" onClick={() => uploadInput.current?.click()} disabled={upload.isPending}>
          {upload.isPending ? <Spinner /> : <Upload className="h-4 w-4" aria-hidden />} Upload PDFs
        </Button>
        <input
          ref={uploadInput}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          hidden
          data-testid="upload-input"
          aria-label="Upload PDF files"
          onChange={async (e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (!files.length) return;
            setNotice([]);
            const res = await upload.mutateAsync(files).catch(() => null);
            if (res) setNotice(res.results.map(describeUpload).filter((m): m is string => !!m));
          }}
        />
        <input
          ref={replaceInput}
          type="file"
          accept="application/pdf,.pdf"
          hidden
          data-testid="replace-input"
          aria-label="Replacement PDF"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file && replaceTarget) replace.mutate({ id: replaceTarget.id, file });
            setReplaceTarget(null);
          }}
        />
      </div>

      {notice.map((n) => <Alert key={n} tone="warning">{n}</Alert>)}
      {mutationError && <Alert>{mutationError.message}</Alert>}
      {docs.isPending && <p className="flex items-center gap-2 text-sm text-slate-500"><Spinner /> Loading documents…</p>}
      {docs.isError && <Alert>Could not load documents. {docs.error.message}</Alert>}
      {docs.data?.length === 0 && (
        <p className="rounded-md border border-dashed border-slate-300 p-3 text-sm text-slate-600">
          No documents yet. Upload a PDF to start asking questions.
        </p>
      )}
      {!!docs.data?.length && (
        <p className="text-xs text-slate-500">
          {selected.size ? `Searching ${selected.size} selected document(s)` : 'Searching all ready documents'}
        </p>
      )}

      <ul className="min-h-0 space-y-1 overflow-y-auto" aria-label="Your documents">
        {docs.data?.map((doc) => {
          const busy = doc.status === 'DELETING';
          return (
            <li key={doc.id} className="rounded-md border border-slate-200 bg-white p-2" data-testid="document-item">
              <div className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={selected.has(doc.id)}
                  disabled={doc.status !== 'READY'}
                  onChange={() => onToggle(doc.id)}
                  aria-label={`Limit questions to ${doc.name}`}
                />
                <FileText className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" title={doc.name}>{doc.name}</p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                    <StatusBadge doc={doc} />
                    {doc.currentVersion && <span>v{doc.currentVersion.versionNumber}</span>}
                    <time dateTime={doc.createdAt}>{new Date(doc.createdAt).toLocaleString()}</time>
                  </div>
                  {doc.status === 'FAILED' && doc.currentVersion?.error && (
                    <p className="mt-1 text-xs text-red-700">{doc.currentVersion.error}</p>
                  )}
                </div>
              </div>
              {!busy && (
                <div className="mt-1 flex justify-end gap-0.5">
                  <Button size="icon" variant="ghost" title="Preview PDF" aria-label={`Preview ${doc.name}`} onClick={() => onPreview(doc)}>
                    <Eye className="h-4 w-4" aria-hidden />
                  </Button>
                  {doc.status === 'FAILED' && (
                    <Button size="icon" variant="ghost" title="Retry processing" aria-label={`Retry ${doc.name}`} onClick={() => retry.mutate(doc.id)}>
                      <RotateCcw className="h-4 w-4" aria-hidden />
                    </Button>
                  )}
                  <Button
                    size="icon"
                    variant="ghost"
                    title="Replace with a new version"
                    aria-label={`Replace ${doc.name}`}
                    onClick={() => {
                      if (!confirm(`Replace "${doc.name}"? The current version stops being searchable immediately and answers citing it are marked stale.`)) return;
                      setReplaceTarget(doc);
                      replaceInput.current?.click();
                    }}
                  >
                    <RefreshCw className="h-4 w-4" aria-hidden />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    title="Delete document"
                    aria-label={`Delete ${doc.name}`}
                    onClick={() => {
                      if (confirm(`Delete "${doc.name}"? Its content and every answer that cited it will be removed. This cannot be undone.`)) {
                        remove.mutate(doc.id);
                      }
                    }}
                  >
                    <Trash2 className="h-4 w-4 text-red-700" aria-hidden />
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
