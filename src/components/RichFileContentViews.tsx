import { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Folder,
  KeyRound,
  Loader2,
  Lock,
  Search,
  Table2,
  WrapText,
} from 'lucide-react';
import {
  decodeTextBlob,
  inspectArchiveBlob,
  parseCsvContent,
  type ArchiveEntry,
  type CoverSnapshotData,
  type CsvDelimiter,
  type InspectedArchive,
} from '../utils/contentPreview';
import {
  formatBytes,
  getFileIconMeta,
  inferMimeFromFileName,
  isArchiveFile,
  isAudioFile,
  isCsvFile,
  isHeicFile,
  isPreviewableImage,
  isPreviewablePdf,
  isTextPreviewFile,
  isVideoFile,
} from '../utils/formatters';
import { convertHeicBlobToJpeg, isRawHeicBlob } from '../utils/heicDecoder';
import { saveBlobOnDevice } from '../utils/mobileDownload';
import { GoogleDriveAudioPlayer } from './GoogleDriveAudioPlayer';

// ---------------------------------------------------------------------------
// 1. Live Card Cover Snapshot (used inside grid thumbnails)
// ---------------------------------------------------------------------------

export function CoverSnapshotCard({
  snapshot,
  variant = 'light',
}: {
  snapshot: CoverSnapshotData;
  variant?: 'light' | 'compact';
}) {
  if (snapshot.kind === 'text') {
    const nonEmptyCount = snapshot.lines.filter((l) => l.trim().length > 0).length;
    return (
      <div className="relative flex h-full w-full flex-col overflow-hidden bg-white text-left select-none pointer-events-none">
        <div className="flex items-center justify-between border-b border-[#E8EDF5] bg-[#F8FAFD] px-2.5 py-1">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold text-[#1A73E8]">
            <FileText className="h-3 w-3 shrink-0" />
            <span>{snapshot.formatLabel}</span>
          </div>
          <span className="font-mono text-[9.5px] text-[#5F6368] tabular-nums">
            {snapshot.totalLines} {snapshot.totalLines === 1 ? 'linia' : 'linii'}
          </span>
        </div>
        <div className="flex-1 overflow-hidden px-2 py-1.5 font-mono text-[9px] leading-[1.38] text-[#2B2F36]">
          {nonEmptyCount === 0 ? (
            <div className="flex h-full items-center justify-center text-[10px] italic text-[#747775]">
              Pusty plik tekstowy
            </div>
          ) : (
            snapshot.lines.slice(0, variant === 'compact' ? 6 : 8).map((line, idx) => (
              <div key={idx} className="flex items-baseline gap-1.5 truncate">
                <span className="w-3.5 shrink-0 text-right text-[8px] text-[#9AA0A6] tabular-nums">
                  {idx + 1}
                </span>
                <span className="truncate">{line || ' '}</span>
              </div>
            ))
          )}
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-white to-transparent" />
      </div>
    );
  }

  if (snapshot.kind === 'csv') {
    const visibleCols = Math.min(4, snapshot.headers.length);
    const headers = snapshot.headers.slice(0, visibleCols);
    const rows = snapshot.rows.slice(0, variant === 'compact' ? 3 : 4);

    return (
      <div className="relative flex h-full w-full flex-col overflow-hidden bg-white text-left select-none pointer-events-none">
        <div className="flex items-center justify-between border-b border-[#DCECE0] bg-[#EEF7F0] px-2.5 py-1">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold text-[#137333]">
            <FileSpreadsheet className="h-3 w-3 shrink-0" />
            <span>CSV</span>
          </div>
          <span className="font-mono text-[9.5px] text-[#1E5631] tabular-nums">
            {snapshot.totalRows} × {snapshot.totalCols}
          </span>
        </div>

        <div className="flex-1 overflow-hidden p-1.5">
          <div className="overflow-hidden rounded border border-[#D7E3DC]">
            <table className="w-full table-fixed border-collapse text-[8.5px] leading-tight">
              <thead>
                <tr className="bg-[#E6F4EA] font-semibold text-[#137333]">
                  {headers.map((h, ci) => (
                    <th
                      key={ci}
                      className="truncate border-b border-r border-[#CFE2D6] px-1 py-0.5 text-left last:border-r-0"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={Math.max(1, visibleCols)}
                      className="px-1.5 py-2 text-center text-[9px] text-[#5F6368]"
                    >
                      Brak wierszy danych
                    </td>
                  </tr>
                ) : (
                  rows.map((r, ri) => (
                    <tr key={ri} className={ri % 2 === 1 ? 'bg-[#F8FAF9]' : 'bg-white'}>
                      {headers.map((_, ci) => (
                        <td
                          key={ci}
                          className="truncate border-b border-r border-[#E6ECE8] px-1 py-0.5 text-[#30343B] last:border-r-0"
                        >
                          {r[ci] ?? ''}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-white to-transparent" />
      </div>
    );
  }

  // Archive snapshot
  const visibleEntries = snapshot.entries.slice(0, variant === 'compact' ? 4 : 5);
  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[#FFFDF8] text-left select-none pointer-events-none">
      <div className="flex items-center justify-between border-b border-[#F3E3C9] bg-[#FEF3E0] px-2.5 py-1">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold text-[#B06000]">
          <FileArchive className="h-3 w-3 shrink-0" />
          <span>{snapshot.formatLabel}</span>
        </div>
        <span className="font-mono text-[9.5px] text-[#8A4F00] tabular-nums">
          {snapshot.fileCount > 0
            ? `${snapshot.fileCount} ${snapshot.fileCount === 1 ? 'plik' : snapshot.fileCount < 5 ? 'pliki' : 'plików'}`
            : snapshot.folderCount > 0
            ? `${snapshot.folderCount} fold.`
            : snapshot.encrypted
            ? 'Hasło'
            : 'Puste'}
        </span>
      </div>

      <div className="flex min-h-0 flex-1 gap-1.5 p-2">
        {snapshot.previewImageUrl && (
          <div className="relative h-full w-[42%] shrink-0 overflow-hidden rounded-md border border-[#E8DEC8] bg-[#F5EFE2]">
            <img
              src={snapshot.previewImageUrl}
              alt={snapshot.previewImageName || 'Podgląd z archiwum'}
              className="h-full w-full object-cover"
            />
          </div>
        )}
        <div className="min-w-0 flex-1 overflow-hidden space-y-1">
          {snapshot.warning && visibleEntries.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-[9.5px] text-[#7A5B2B]">
              {snapshot.encrypted ? <Lock className="h-4 w-4 text-[#B06000]" /> : <Archive className="h-4 w-4 text-[#B06000]" />}
              <span className="line-clamp-3 leading-tight">
                {snapshot.encrypted ? 'Archiwum chronione hasłem' : snapshot.warning}
              </span>
            </div>
          ) : visibleEntries.length === 0 ? (
            <div className="flex h-full items-center justify-center text-[10px] text-[#7A5B2B]">
              Puste archiwum
            </div>
          ) : (
            visibleEntries.map((entry, idx) => {
              const { Icon: EntryIcon, colorClass } = entry.isDirectory
                ? { Icon: Folder, colorClass: 'text-[#B06000]' }
                : getFileIconMeta(inferMimeFromFileName(entry.name), entry.name);
              return (
                <div
                  key={`${entry.path}-${idx}`}
                  className="flex items-center justify-between gap-1.5 rounded bg-white/85 px-1.5 py-0.5 text-[9.5px] text-[#2A2D34] ring-1 ring-[#EFE6D5]"
                >
                  <div className="flex min-w-0 items-center gap-1">
                    <EntryIcon className={`h-2.5 w-2.5 shrink-0 ${colorClass}`} />
                    <span className="truncate font-medium">{entry.name}</span>
                  </div>
                  {!entry.isDirectory && entry.size > 0 && (
                    <span className="shrink-0 font-mono text-[8.5px] text-[#747775] tabular-nums">
                      {formatBytes(entry.size)}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {snapshot.totalUncompressedSize > 0 && (
        <div className="border-t border-[#F4EAD8] bg-[#FFF9EE] px-2.5 py-0.5 text-[9px] text-[#7A5B2B] tabular-nums">
          Rozmiar po rozpakowaniu: {formatBytes(snapshot.totalUncompressedSize)}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. TXT / Code / Log / Markdown Interactive Viewer
// ---------------------------------------------------------------------------

export function TextPreviewView({
  blob,
  fileName,
  onDownload,
}: {
  blob: Blob;
  fileName: string;
  onDownload?: () => void;
}) {
  const [text, setText] = useState<string>('');
  const [encoding, setEncoding] = useState<string>('UTF-8');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [wrap, setWrap] = useState<boolean>(true);
  const [search, setSearch] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void decodeTextBlob(blob)
      .then((res) => {
        if (cancelled) return;
        setText(res.text);
        setEncoding(res.encoding);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Nie udało się odczytać pliku tekstowego.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [blob]);

  const lines = useMemo(() => text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/), [text]);
  const queryLower = search.trim().toLowerCase();
  const filteredLines = useMemo(() => {
    if (!queryLower) {
      return lines.map((content, idx) => ({ lineNumber: idx + 1, content }));
    }
    return lines
      .map((content, idx) => ({ lineNumber: idx + 1, content }))
      .filter((item) => item.content.toLowerCase().includes(queryLower));
  }, [lines, queryLower]);

  if (loading) {
    return (
      <div className="flex flex-col items-center gap-2 text-white/80">
        <Loader2 className="h-7 w-7 animate-spin text-blue-400" />
        <span className="text-xs">Wczytywanie zawartości pliku...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-4 max-w-md rounded-2xl border border-white/15 bg-[#1E1F22] p-6 text-center text-white">
        <p className="text-sm font-medium text-[#F28B82]">{error}</p>
        {onDownload && (
          <button
            type="button"
            onClick={onDownload}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-[#0B57D0] px-4 py-2 text-xs font-medium text-white hover:bg-[#1B6EF3]"
          >
            <Download className="h-4 w-4" />
            Pobierz plik
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full max-h-[82dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#16181D] text-slate-100 shadow-2xl">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#1E2128] px-3 py-2.5 sm:px-4">
        <div className="flex items-center gap-2 text-xs text-slate-300">
          <FileText className="h-4 w-4 text-blue-400" />
          <span className="font-medium text-white truncate max-w-[180px] sm:max-w-[260px]" title={fileName}>
            {fileName}
          </span>
          <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
            {encoding}
          </span>
          <span className="font-mono text-[11px] text-slate-400 tabular-nums">
            {lines.length} {lines.length === 1 ? 'linia' : 'linii'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Szukaj w tekście..."
              className="h-8 w-40 rounded-lg border border-white/15 bg-[#121418] pl-8 pr-2.5 text-xs text-white placeholder:text-slate-500 focus:border-blue-400 focus:outline-none sm:w-52"
            />
          </div>

          <button
            type="button"
            onClick={() => setWrap((w) => !w)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
              wrap
                ? 'border-blue-400/50 bg-blue-500/20 text-blue-200'
                : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/10'
            }`}
            title="Zawijanie wierszy"
          >
            <WrapText className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Zawijaj</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(text).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              }).catch(() => {});
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 text-xs font-medium text-slate-200 hover:bg-white/10"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? 'Skopiowano' : 'Kopiuj'}</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-4 font-mono text-[12px] sm:text-[13px] leading-relaxed select-text">
        {filteredLines.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400">
            Brak wierszy pasujących do wyszukiwania.
          </div>
        ) : (
          <div className={wrap ? 'space-y-0.5' : 'min-w-max space-y-0.5'}>
            {filteredLines.slice(0, 10000).map((item) => (
              <div
                key={item.lineNumber}
                className="flex items-start gap-3 rounded px-1.5 py-0.5 hover:bg-white/[0.04]"
              >
                <span className="w-10 shrink-0 select-none text-right text-[11px] text-slate-500 tabular-nums">
                  {item.lineNumber}
                </span>
                <span className={wrap ? 'min-w-0 flex-1 whitespace-pre-wrap break-words text-slate-100' : 'whitespace-pre text-slate-100'}>
                  {item.content || ' '}
                </span>
              </div>
            ))}
            {filteredLines.length > 10000 && (
              <div className="pt-3 text-center text-xs text-slate-400">
                Wyświetlono pierwsze 10 000 linii (pobierz plik, aby zobaczyć całość).
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. CSV / TSV Interactive Table Viewer
// ---------------------------------------------------------------------------

export function CsvPreviewView({
  blob,
  fileName,
  onDownload,
}: {
  blob: Blob;
  fileName: string;
  onDownload?: () => void;
}) {
  const [rawText, setRawText] = useState<string>('');
  const [encoding, setEncoding] = useState<string>('UTF-8');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [delimiterMode, setDelimiterMode] = useState<CsvDelimiter | 'auto'>('auto');
  const [search, setSearch] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void decodeTextBlob(blob)
      .then((res) => {
        if (cancelled) return;
        setRawText(res.text);
        setEncoding(res.encoding);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Nie udało się odczytać arkusza CSV.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [blob]);

  const parsed = useMemo(() => {
    if (!rawText && loading) return null;
    return parseCsvContent(rawText, delimiterMode);
  }, [rawText, delimiterMode, loading]);

  const queryLower = search.trim().toLowerCase();
  const visibleRows = useMemo(() => {
    if (!parsed) return [];
    if (!queryLower) {
      return parsed.rows.map((cells, idx) => ({ rowIndex: idx + 1, cells }));
    }
    return parsed.rows
      .map((cells, idx) => ({ rowIndex: idx + 1, cells }))
      .filter((r) => r.cells.some((c) => c.toLowerCase().includes(queryLower)));
  }, [parsed, queryLower]);

  if (loading) {
    return (
      <div className="flex flex-col items-center gap-2 text-white/80">
        <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
        <span className="text-xs">Parsowanie tabeli CSV...</span>
      </div>
    );
  }

  if (error || !parsed) {
    return (
      <div className="mx-4 max-w-md rounded-2xl border border-white/15 bg-[#1E1F22] p-6 text-center text-white">
        <p className="text-sm font-medium text-[#F28B82]">{error || 'Błąd odczytu CSV'}</p>
        {onDownload && (
          <button
            type="button"
            onClick={onDownload}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-[#0B57D0] px-4 py-2 text-xs font-medium text-white hover:bg-[#1B6EF3]"
          >
            <Download className="h-4 w-4" />
            Pobierz plik
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full max-h-[82dvh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-[#C4C7C5]/30 bg-white text-[#1F1F1F] shadow-2xl">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E1E3E1] bg-[#F8FAFD] px-3 py-2.5 sm:px-4">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <FileSpreadsheet className="h-4 w-4 text-[#188038]" />
          <span className="font-semibold text-[#1F1F1F] truncate max-w-[180px] sm:max-w-[260px]" title={fileName}>
            {fileName}
          </span>
          <span className="rounded bg-[#E6F4EA] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[#137333] tabular-nums">
            {parsed.totalRows} wierszy · {parsed.columnCount} kol.
          </span>
          <span className="rounded bg-[#E9EEF6] px-1.5 py-0.5 font-mono text-[10px] text-[#444746]">
            {encoding}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#5F6368]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filtruj wiersze..."
              className="h-8 w-40 rounded-lg border border-[#C4C7C5] bg-white pl-8 pr-2.5 text-xs text-[#1F1F1F] focus:border-[#0B57D0] focus:outline-none sm:w-52"
            />
          </div>

          <label className="inline-flex items-center gap-1.5 text-xs text-[#444746]">
            <Table2 className="h-3.5 w-3.5 text-[#5F6368]" />
            <select
              value={delimiterMode}
              onChange={(e) => setDelimiterMode(e.target.value as CsvDelimiter | 'auto')}
              className="h-8 rounded-lg border border-[#C4C7C5] bg-white px-2 text-xs font-medium text-[#1F1F1F] focus:border-[#0B57D0] focus:outline-none"
            >
              <option value="auto">
                Auto ({parsed.delimiter === '\t' ? 'Tab' : parsed.delimiter})
              </option>
              <option value=";">Średnik (;)</option>
              <option value=",">Przecinek (,)</option>
              <option value="&#9;">Tabulator</option>
              <option value="|">Kreska (|)</option>
            </select>
          </label>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto bg-white">
        <table className="min-w-full border-collapse text-left text-xs select-text">
          <thead className="sticky top-0 z-10 bg-[#EDF4EF] text-[#137333] shadow-[inset_0_-1px_0_#C8DFCE]">
            <tr>
              <th className="sticky left-0 z-20 w-12 border-r border-[#D4E4D8] bg-[#E3EFE6] px-2 py-2 text-right font-mono text-[11px] font-semibold text-[#444746]">
                #
              </th>
              {parsed.headers.map((h, i) => (
                <th
                  key={i}
                  className="max-w-[260px] whitespace-nowrap border-r border-[#D4E4D8] px-3 py-2 font-semibold last:border-r-0"
                  title={h}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr>
                <td
                  colSpan={parsed.columnCount + 1}
                  className="px-4 py-12 text-center text-xs text-[#5F6368]"
                >
                  Brak wierszy pasujących do filtra.
                </td>
              </tr>
            ) : (
              visibleRows.map((row) => (
                <tr key={row.rowIndex} className="border-b border-[#ECEFF1] hover:bg-[#F4F8FD]">
                  <td className="sticky left-0 border-r border-[#E1E3E1] bg-[#F8FAFD] px-2 py-1.5 text-right font-mono text-[11px] text-[#5F6368] tabular-nums">
                    {row.rowIndex}
                  </td>
                  {row.cells.map((val, ci) => (
                    <td
                      key={ci}
                      className="max-w-[300px] truncate border-r border-[#ECEFF1] px-3 py-1.5 text-[#1F1F1F] last:border-r-0"
                      title={val}
                    >
                      {val}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
        {parsed.truncated && (
          <div className="border-t border-[#E1E3E1] bg-[#F8FAFD] px-4 py-2 text-center text-xs text-[#5F6368]">
            Wyświetlono pierwsze 5 000 wierszy (pobierz plik, aby otworzyć pełny arkusz).
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. Interactive Archive Explorer (.zip, .rar, .tar, .tar.gz, .tgz, .gz)
// ---------------------------------------------------------------------------

interface SelectedInnerEntryPreview {
  entry: ArchiveEntry;
  blob: Blob;
  objectUrl: string | null;
  mimeType: string;
  kind: 'image' | 'pdf' | 'audio' | 'video' | 'csv' | 'text' | 'archive' | 'binary';
}

export function ArchiveExplorerView({
  blob,
  fileName,
  onDownloadArchive,
}: {
  blob: Blob;
  fileName: string;
  onDownloadArchive?: () => void;
}) {
  const [inspected, setInspected] = useState<InspectedArchive | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [passwordInput, setPasswordInput] = useState<string>('');
  const [submittedPassword, setSubmittedPassword] = useState<string | undefined>(undefined);
  const [currentDir, setCurrentDir] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [extractingPath, setExtractingPath] = useState<string | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [innerPreview, setInnerPreview] = useState<SelectedInnerEntryPreview | null>(null);

  useEffect(() => {
    setCurrentDir('');
    setSearch('');
    setPasswordInput('');
    setSubmittedPassword(undefined);
    setInnerPreview((prev) => {
      if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
      return null;
    });
  }, [blob, fileName]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setExtractError(null);
    void inspectArchiveBlob(blob, fileName, submittedPassword)
      .then((res) => {
        if (cancelled) return;
        setInspected(res);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Nie udało się otworzyć archiwum.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [blob, fileName, submittedPassword]);

  useEffect(() => {
    return () => {
      if (innerPreview?.objectUrl) {
        URL.revokeObjectURL(innerPreview.objectUrl);
      }
    };
  }, [innerPreview]);

  const currentItems = useMemo(() => {
    if (!inspected) return [];
    const q = search.trim().toLowerCase();

    if (q) {
      return inspected.entries
        .filter((e) => e.path.toLowerCase().includes(q))
        .sort((a, b) => {
          if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
          return a.path.localeCompare(b.path, 'pl', { numeric: true, sensitivity: 'base' });
        });
    }

    const folderMap = new Map<string, ArchiveEntry>();
    const filesHere: ArchiveEntry[] = [];
    const prefix = currentDir ? `${currentDir}/` : '';

    for (const e of inspected.entries) {
      if (currentDir && !e.path.startsWith(prefix)) continue;
      const rel = currentDir ? e.path.slice(prefix.length) : e.path;
      if (!rel) continue;
      const slashIdx = rel.indexOf('/');
      if (slashIdx >= 0) {
        const subFolderName = rel.slice(0, slashIdx);
        const subFolderPath = currentDir ? `${currentDir}/${subFolderName}` : subFolderName;
        if (!folderMap.has(subFolderPath)) {
          folderMap.set(subFolderPath, {
            path: subFolderPath,
            rawPath: subFolderPath,
            name: subFolderName,
            dirPath: currentDir,
            isDirectory: true,
            size: 0,
          });
        }
      } else if (e.isDirectory) {
        if (!folderMap.has(e.path)) {
          folderMap.set(e.path, e);
        }
      } else {
        filesHere.push(e);
      }
    }

    const foldersSorted = Array.from(folderMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name, 'pl', { numeric: true, sensitivity: 'base' })
    );
    const filesSorted = filesHere.sort((a, b) =>
      a.name.localeCompare(b.name, 'pl', { numeric: true, sensitivity: 'base' })
    );
    return [...foldersSorted, ...filesSorted];
  }, [inspected, currentDir, search]);

  const breadcrumbs = useMemo(() => {
    if (!currentDir) return [];
    const parts = currentDir.split('/');
    return parts.map((name, idx) => ({
      name,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [currentDir]);

  const handleOpenOrExtract = async (entry: ArchiveEntry, mode: 'preview' | 'download') => {
    if (!inspected) return;
    if (entry.isDirectory) {
      setCurrentDir(entry.path);
      setSearch('');
      return;
    }

    setExtractError(null);
    setExtractingPath(entry.path);
    try {
      let entryBlob = await inspected.extractFileBlob(entry.path);

      if (mode === 'download') {
        saveBlobOnDevice(entryBlob, entry.name);
        return;
      }

      const inferredMime = inferMimeFromFileName(entry.name);
      if (isHeicFile(inferredMime, entry.name) && (await isRawHeicBlob(entryBlob, entry.name, inferredMime))) {
        entryBlob = await convertHeicBlobToJpeg(entryBlob, {
          quality: 0.9,
          maxDimension: 2200,
        });
      }

      const kind: SelectedInnerEntryPreview['kind'] = isPreviewableImage(inferredMime, entry.name)
        ? 'image'
        : isPreviewablePdf(inferredMime)
        ? 'pdf'
        : isAudioFile(inferredMime, entry.name)
        ? 'audio'
        : isVideoFile(inferredMime, entry.name)
        ? 'video'
        : isCsvFile(inferredMime, entry.name)
        ? 'csv'
        : isTextPreviewFile(inferredMime, entry.name)
        ? 'text'
        : isArchiveFile(inferredMime, entry.name)
        ? 'archive'
        : 'binary';

      const needsObjectUrl =
        kind === 'image' || kind === 'pdf' || kind === 'audio' || kind === 'video';
      const objectUrl = needsObjectUrl ? URL.createObjectURL(entryBlob) : null;

      setInnerPreview((prev) => {
        if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
        return {
          entry,
          blob: entryBlob,
          objectUrl,
          mimeType: inferredMime,
          kind,
        };
      });
    } catch (err) {
      setExtractError(
        err instanceof Error ? err.message : `Nie udało się rozpakować „${entry.name}”.`
      );
    } finally {
      setExtractingPath(null);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center gap-2 text-white/80">
        <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
        <span className="text-xs">Otwieranie zawartości archiwum...</span>
      </div>
    );
  }

  if (error || !inspected) {
    return (
      <div className="mx-4 max-w-md rounded-2xl border border-white/15 bg-[#1E1F22] p-6 text-center text-white">
        <FileArchive className="mx-auto h-10 w-10 text-amber-400" />
        <p className="mt-3 text-sm font-semibold">Nie udało się otworzyć archiwum</p>
        <p className="mt-1.5 text-xs text-slate-300">{error}</p>
        {onDownloadArchive && (
          <button
            type="button"
            onClick={onDownloadArchive}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-[#0B57D0] px-5 py-2 text-xs font-medium text-white hover:bg-[#1B6EF3]"
          >
            <Download className="h-4 w-4" />
            Pobierz archiwum
          </button>
        )}
      </div>
    );
  }

  // Nested file preview view inside the archive
  if (innerPreview) {
    return (
      <div className="flex h-full max-h-[82dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#16181D] text-white shadow-2xl">
        <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-[#1E2128] px-3 py-2.5 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setInnerPreview((prev) => {
                  if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
                  return null;
                });
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/10 px-3 text-xs font-medium text-white hover:bg-white/20"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Wróć do archiwum</span>
            </button>
            <div className="min-w-0">
              <p className="truncate text-xs font-medium text-white sm:text-sm">
                {innerPreview.entry.name}
              </p>
              <p className="truncate text-[10.5px] text-slate-400">
                {fileName} / {innerPreview.entry.path} · {formatBytes(innerPreview.blob.size)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => saveBlobOnDevice(innerPreview.blob, innerPreview.entry.name)}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-[#0B57D0] px-3.5 text-xs font-medium text-white hover:bg-[#1B6EF3]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Wypakuj plik</span>
          </button>
        </div>

        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-3">
          {innerPreview.kind === 'image' && innerPreview.objectUrl ? (
            <img
              src={innerPreview.objectUrl}
              alt={innerPreview.entry.name}
              className="max-h-full max-w-full rounded-lg object-contain"
            />
          ) : innerPreview.kind === 'pdf' && innerPreview.objectUrl ? (
            <iframe
              src={innerPreview.objectUrl}
              title={innerPreview.entry.name}
              className="h-full w-full rounded-xl bg-white"
            />
          ) : innerPreview.kind === 'audio' && innerPreview.objectUrl ? (
            <GoogleDriveAudioPlayer
              src={innerPreview.objectUrl}
              fileName={innerPreview.entry.name}
              loading={false}
            />
          ) : innerPreview.kind === 'video' && innerPreview.objectUrl ? (
            <video
              src={innerPreview.objectUrl}
              controls
              playsInline
              className="max-h-full max-w-full rounded-xl bg-black"
            />
          ) : innerPreview.kind === 'csv' ? (
            <CsvPreviewView
              blob={innerPreview.blob}
              fileName={innerPreview.entry.name}
              onDownload={() => saveBlobOnDevice(innerPreview.blob, innerPreview.entry.name)}
            />
          ) : innerPreview.kind === 'text' ? (
            <TextPreviewView
              blob={innerPreview.blob}
              fileName={innerPreview.entry.name}
              onDownload={() => saveBlobOnDevice(innerPreview.blob, innerPreview.entry.name)}
            />
          ) : innerPreview.kind === 'archive' ? (
            <ArchiveExplorerView
              blob={innerPreview.blob}
              fileName={innerPreview.entry.name}
              onDownloadArchive={() => saveBlobOnDevice(innerPreview.blob, innerPreview.entry.name)}
            />
          ) : (
            <div className="max-w-sm rounded-2xl border border-white/10 bg-white/5 p-6 text-center">
              <p className="text-sm font-medium">Brak podglądu dla tego formatu</p>
              <p className="mt-1 text-xs text-slate-400">
                Możesz pobrać ten wypakowany plik bezpośrednio na urządzenie.
              </p>
              <button
                type="button"
                onClick={() => saveBlobOnDevice(innerPreview.blob, innerPreview.entry.name)}
                className="mt-4 inline-flex items-center gap-2 rounded-full bg-[#0B57D0] px-4 py-2 text-xs font-medium text-white hover:bg-[#1B6EF3]"
              >
                <Download className="h-4 w-4" />
                Pobierz „{innerPreview.entry.name}”
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full max-h-[82dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#C4C7C5]/30 bg-white text-[#1F1F1F] shadow-2xl">
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E1E3E1] bg-[#FFFDF8] px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#FEF3E0] text-[#B06000]">
            <FileArchive className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-xs font-semibold text-[#1F1F1F] sm:text-sm" title={fileName}>
                {fileName}
              </span>
              <span className="rounded bg-[#FEF3E0] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#B06000]">
                {inspected.formatLabel}
              </span>
            </div>
            <p className="text-[11px] text-[#5F6368] tabular-nums">
              {inspected.fileCount} {inspected.fileCount === 1 ? 'plik' : inspected.fileCount < 5 ? 'pliki' : 'plików'}
              {inspected.folderCount > 0 ? ` · ${inspected.folderCount} fold.` : ''}
              {inspected.totalUncompressedSize > 0
                ? ` · Rozpakowane: ${formatBytes(inspected.totalUncompressedSize)}`
                : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {inspected.entries.length > 0 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#5F6368]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Szukaj w archiwum..."
                className="h-8 w-40 rounded-lg border border-[#C4C7C5] bg-white pl-8 pr-2.5 text-xs text-[#1F1F1F] focus:border-[#0B57D0] focus:outline-none sm:w-52"
              />
            </div>
          )}
          {onDownloadArchive && (
            <button
              type="button"
              onClick={onDownloadArchive}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#0B57D0] px-3.5 text-xs font-medium text-white hover:bg-[#0842A0]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Całe archiwum</span>
            </button>
          )}
        </div>
      </div>

      {/* Breadcrumbs bar */}
      {inspected.entries.length > 0 && !search.trim() && (
        <div className="flex flex-wrap items-center gap-1 border-b border-[#ECEFF1] bg-[#F8FAFD] px-3 py-1.5 text-xs sm:px-4">
          <button
            type="button"
            onClick={() => setCurrentDir('')}
            className={`rounded px-2 py-0.5 font-medium hover:bg-[#E9EEF6] ${
              !currentDir ? 'text-[#0B57D0]' : 'text-[#444746]'
            }`}
          >
            Zawartość główna
          </button>
          {breadcrumbs.map((crumb, idx) => (
            <div key={crumb.path} className="flex items-center gap-1">
              <ChevronRight className="h-3.5 w-3.5 text-[#747775]" />
              <button
                type="button"
                onClick={() => setCurrentDir(crumb.path)}
                className={`rounded px-2 py-0.5 font-medium hover:bg-[#E9EEF6] ${
                  idx === breadcrumbs.length - 1 ? 'text-[#0B57D0]' : 'text-[#444746]'
                }`}
              >
                {crumb.name}
              </button>
            </div>
          ))}
        </div>
      )}

      {extractError && (
        <div className="border-b border-[#FAD2CF] bg-[#FCE8E6] px-4 py-2 text-xs text-[#B3261E]">
          {extractError}
        </div>
      )}

      {/* Content area */}
      <div className="min-h-0 flex-1 overflow-auto p-2 sm:p-3">
        {inspected.needsPassword ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setSubmittedPassword(passwordInput);
            }}
            className="mx-auto my-8 max-w-sm rounded-2xl border border-[#E1E3E1] bg-[#F8FAFD] p-5 text-center"
          >
            <KeyRound className="mx-auto h-8 w-8 text-[#B06000]" />
            <p className="mt-2.5 text-sm font-semibold text-[#1F1F1F]">
              Archiwum zabezpieczone hasłem
            </p>
            {inspected.warning && (
              <p className="mt-1 text-xs text-[#5F6368]">{inspected.warning}</p>
            )}
            <div className="mt-3 flex gap-2">
              <input
                type="password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="Wpisz hasło..."
                className="h-9 min-w-0 flex-1 rounded-lg border border-[#C4C7C5] bg-white px-3 text-xs focus:border-[#0B57D0] focus:outline-none"
              />
              <button
                type="submit"
                className="h-9 rounded-lg bg-[#0B57D0] px-4 text-xs font-medium text-white hover:bg-[#0842A0]"
              >
                Odblokuj
              </button>
            </div>
          </form>
        ) : inspected.warning && inspected.entries.length === 0 ? (
          <div className="mx-auto my-10 max-w-md rounded-2xl border border-[#E1E3E1] bg-[#F8FAFD] p-6 text-center">
            <FileArchive className="mx-auto h-10 w-10 text-[#B06000]" />
            <p className="mt-3 text-sm font-medium text-[#1F1F1F]">{inspected.warning}</p>
            {onDownloadArchive && (
              <button
                type="button"
                onClick={onDownloadArchive}
                className="mt-4 inline-flex items-center gap-2 rounded-full bg-[#0B57D0] px-5 py-2 text-xs font-medium text-white hover:bg-[#0842A0]"
              >
                <Download className="h-4 w-4" />
                Pobierz archiwum
              </button>
            )}
          </div>
        ) : currentItems.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#5F6368]">
            {search.trim()
              ? 'Brak plików pasujących do wyszukiwania w archiwum.'
              : 'Ten folder w archiwum jest pusty.'}
          </div>
        ) : (
          <div className="divide-y divide-[#F1F3F4] rounded-xl border border-[#E1E3E1] bg-white">
            {currentItems.map((entry) => {
              const mime = entry.isDirectory
                ? 'application/vnd.google-apps.folder'
                : inferMimeFromFileName(entry.name);
              const { Icon, colorClass, label } = entry.isDirectory
                ? { Icon: Folder, colorClass: 'text-[#B06000]', label: 'Folder' }
                : getFileIconMeta(mime, entry.name);
              const isBusy = extractingPath === entry.path;
              const previewSupported =
                !entry.isDirectory &&
                (isPreviewableImage(mime, entry.name) ||
                  isPreviewablePdf(mime) ||
                  isAudioFile(mime, entry.name) ||
                  isVideoFile(mime, entry.name) ||
                  isCsvFile(mime, entry.name) ||
                  isTextPreviewFile(mime, entry.name) ||
                  isArchiveFile(mime, entry.name));

              return (
                <div
                  key={entry.path}
                  className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-[#F8FAFD]"
                >
                  <button
                    type="button"
                    disabled={Boolean(extractingPath)}
                    onClick={() =>
                      void handleOpenOrExtract(
                        entry,
                        entry.isDirectory || previewSupported ? 'preview' : 'download'
                      )
                    }
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                  >
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                        entry.isDirectory ? 'bg-[#FEF3E0]' : 'bg-[#F0F4F9]'
                      }`}
                    >
                      <Icon className={`h-4 w-4 ${colorClass}`} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium text-[#1F1F1F]">
                          {search.trim() ? entry.path : entry.name}
                        </span>
                        {entry.encrypted && (
                          <span title="Plik zaszyfrowany hasłem">
                            <Lock className="h-3 w-3 shrink-0 text-[#B06000]" />
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-[#5F6368] tabular-nums">
                        {entry.isDirectory
                          ? 'Folder — kliknij, aby wejść'
                          : `${label}${entry.size > 0 ? ` · ${formatBytes(entry.size)}` : ''}`}
                      </p>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    {!entry.isDirectory && (
                      <>
                        {previewSupported && (
                          <button
                            type="button"
                            disabled={Boolean(extractingPath)}
                            onClick={() => void handleOpenOrExtract(entry, 'preview')}
                            title="Podgląd pliku"
                            className="inline-flex h-8 items-center gap-1 rounded-full bg-[#EDF2FA] px-2.5 text-[11px] font-medium text-[#0B57D0] hover:bg-[#D3E3FD] disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                            <span className="hidden sm:inline">Podgląd</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={Boolean(extractingPath)}
                          onClick={() => void handleOpenOrExtract(entry, 'download')}
                          title={`Wypakuj i pobierz ${entry.name}`}
                          className="flex h-8 w-8 items-center justify-center rounded-full text-[#444746] hover:bg-[#E9EEF6] hover:text-[#0B57D0] disabled:opacity-50"
                        >
                          {isBusy && !previewSupported ? (
                            <Loader2 className="h-4 w-4 animate-spin text-[#0B57D0]" />
                          ) : (
                            <Download className="h-4 w-4" />
                          )}
                        </button>
                      </>
                    )}
                    {entry.isDirectory && (
                      <ChevronRight className="h-4 w-4 text-[#747775]" />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
