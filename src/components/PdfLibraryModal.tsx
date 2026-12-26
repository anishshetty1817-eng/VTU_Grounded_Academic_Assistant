import React, { useEffect, useState } from 'react';
import { FileText, Loader2, RefreshCw, X } from 'lucide-react';

interface IndexedPdf {
  id: string;
  filename: string;
  chunks: number;
}

interface PdfLibraryModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const PdfLibraryModal: React.FC<PdfLibraryModalProps> = ({ isOpen, onClose }) => {
  const [documents, setDocuments] = useState<IndexedPdf[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);

  const refreshLibrary = async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/documents');
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.detail || 'Could not scan the textbooks folder.');
      setDocuments(data.documents || []);
      setWarnings(data.warnings || []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not scan the textbooks folder.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) void refreshLibrary();
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4" role="dialog" aria-modal="true" aria-labelledby="pdf-library-title">
      <section className="w-full max-w-xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700"><FileText className="h-4 w-4" /></div>
            <div>
              <h2 id="pdf-library-title" className="text-sm font-bold text-slate-950">Workspace textbooks</h2>
              <p className="text-xs text-slate-500">Only indexed PDFs can ground answers.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900" aria-label="Close PDF library"><X className="h-4 w-4" /></button>
        </header>

        <div className="p-5">
          <div className="border border-emerald-200 bg-emerald-50 px-4 py-3">
            <p className="text-xs font-semibold text-emerald-950">Add PDFs to the project folder</p>
            <code className="mt-1 block break-all text-[11px] text-emerald-900">textbooks/</code>
            <p className="mt-1 text-[11px] text-emerald-800">Copy your PDFs there, then refresh this list. The app does not upload files.</p>
          </div>
          <button type="button" onClick={() => void refreshLibrary()} disabled={loading} className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60">
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {loading ? 'Scanning textbooks folder...' : 'Scan folder and refresh index'}
          </button>

          {error && <p role="alert" className="mt-3 rounded-md bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</p>}
          {!!warnings.length && <ul className="mt-3 list-disc space-y-1 bg-amber-50 px-4 py-2 text-[11px] text-amber-900">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}

          <div className="mt-5 border-t border-slate-200 pt-4">
            <h3 className="mb-2 text-xs font-semibold text-slate-700">Indexed PDFs <span className="font-mono text-slate-400">{documents.length}</span></h3>
            {loading ? (
              <div className="flex items-center gap-2 py-5 text-xs text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Loading library...</div>
            ) : documents.length ? (
              <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto">
                {documents.map((document) => (
                  <li key={document.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FileText className="h-4 w-4 shrink-0 text-emerald-700" />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-slate-800">{document.filename}</p>
                        <p className="text-[10px] text-slate-500">{document.chunks} text chunks</p>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="py-5 text-center text-xs text-slate-500">No PDFs indexed yet.</p>
            )}
          </div>
        </div>
      </section>
    </div>
  );
};