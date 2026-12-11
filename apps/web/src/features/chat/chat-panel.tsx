'use client';

import type { Citation } from '@di/shared';
import { Send } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Spinner } from '@/components/ui';
import { useDocuments } from '../documents/hooks';
import { MessageBubble } from './answer';
import { useAsk, useMessages } from './hooks';

export function ChatPanel({
  conversationId,
  onConversation,
  selectedDocuments,
  onOpenCitation,
}: {
  conversationId: string | null;
  onConversation: (id: string) => void;
  selectedDocuments: string[];
  onOpenCitation: (c: Citation) => void;
}) {
  const docs = useDocuments();
  const messages = useMessages(conversationId);
  const ask = useAsk();
  const [question, setQuestion] = useState('');
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const readyCount = docs.data?.filter((d) => d.status === 'READY').length ?? 0;
  const processing = docs.data?.some((d) => d.status === 'UPLOADED' || d.status === 'PROCESSING');

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages.data?.length, pendingQuestion]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const q = question.trim();
    if (!q || ask.isPending) return;
    setPendingQuestion(q);
    setQuestion('');
    try {
      const { conversationId: id } = await ask.mutateAsync({ conversationId, question: q, documentIds: selectedDocuments });
      if (id !== conversationId) onConversation(id);
    } catch {
      setQuestion(q); // keep the question so the user can retry
    } finally {
      setPendingQuestion(null);
    }
  }

  const empty = !messages.data?.length && !pendingQuestion;

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Chat">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite">
        {messages.isPending && conversationId && <p className="flex items-center gap-2 text-sm text-slate-500"><Spinner /> Loading conversation…</p>}
        {messages.isError && <Alert>Could not load this conversation. {messages.error.message}</Alert>}
        {empty && (
          <div className="mx-auto mt-10 max-w-md text-center text-sm text-slate-600">
            <h2 className="mb-2 text-lg font-semibold text-slate-800">Ask your documents</h2>
            {docs.data?.length === 0 && <p>Upload a PDF from the sidebar to get started.</p>}
            {!!docs.data?.length && readyCount === 0 && (
              <p>{processing ? 'Your documents are still being processed. You can ask once one is ready.' : 'No document is ready to search. Retry or upload a PDF.'}</p>
            )}
            {readyCount > 0 && <p>Answers cite the exact document and page they come from. If the documents don’t say, you’ll be told.</p>}
          </div>
        )}
        {messages.data?.map((m) => <MessageBubble key={m.id} message={m} onOpen={onOpenCitation} />)}
        {pendingQuestion && (
          <>
            <div className="flex justify-end">
              <p className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-blue-700/80 px-3 py-2 text-sm text-white">{pendingQuestion}</p>
            </div>
            <p className="flex items-center gap-2 text-sm text-slate-500" role="status"><Spinner /> Searching your documents…</p>
          </>
        )}
        {ask.isError && <Alert>{ask.error.message}</Alert>}
        <div ref={bottom} />
      </div>

      <form onSubmit={onSubmit} className="border-t border-slate-200 bg-white p-3">
        <div className="flex items-end gap-2">
          <label htmlFor="question" className="sr-only">Your question</label>
          <textarea
            id="question"
            rows={2}
            maxLength={2000}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={readyCount ? 'Ask a question about your documents…' : 'Upload or wait for a ready document to ask questions'}
            disabled={readyCount === 0}
            className="min-h-10 flex-1 resize-none rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
          />
          <Button type="submit" disabled={!question.trim() || ask.isPending || readyCount === 0} aria-label="Send question">
            {ask.isPending ? <Spinner /> : <Send className="h-4 w-4" aria-hidden />}
          </Button>
        </div>
      </form>
    </section>
  );
}
