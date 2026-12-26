import React, { useCallback, useState } from 'react';
import { useDropzone } from 'react-dropzone';
import imageCompression from 'browser-image-compression';
import { Upload, X, CheckCircle2 } from 'lucide-react';

export interface ProcessedMediaVariant {
  name: string;
  originalSizeKb: number;
  optimizedSizeKb: number;
  thumbnailDataUrl: string;
  mediumDataUrl: string;
  largeDataUrl: string;
}

async function resizeImageToDataUrl(file: File, maxWidth: number, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const ratio = Math.min(1, maxWidth / img.width);
        const w = Math.round(img.width * ratio);
        const h = Math.round(img.height * ratio);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas unavailable'));
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => reject(new Error('Invalid image file'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

interface Props {
  label: string;
  maxFiles?: number;
  onMediaReady: (variants: ProcessedMediaVariant[]) => void;
}

export const DropzoneMediaUploader: React.FC<Props> = ({
  label,
  maxFiles = 4,
  onMediaReady,
}) => {
  const [items, setItems] = useState<ProcessedMediaVariant[]>([]);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onDrop = useCallback(
    async (acceptedFiles: File[]) => {
      setError(null);
      setProcessing(true);
      try {
        const next: ProcessedMediaVariant[] = [];
        for (const file of acceptedFiles.slice(0, maxFiles)) {
          if (file.size > 10 * 1024 * 1024) {
            throw new Error(`${file.name} exceeds 10MB upload limit.`);
          }
          const compressedFile = await imageCompression(file, {
            maxSizeMB: 0.45,
            maxWidthOrHeight: 1200,
            useWebWorker: true,
          }).catch(() => file);
          const [thumb, medium, large] = await Promise.all([
            resizeImageToDataUrl(compressedFile, 320, 0.72),
            resizeImageToDataUrl(compressedFile, 720, 0.78),
            resizeImageToDataUrl(compressedFile, 1200, 0.84),
          ]);
          const approxBytes = Math.round((medium.length * 3) / 4);
          next.push({
            name: file.name,
            originalSizeKb: Math.round(file.size / 1024),
            optimizedSizeKb: Math.round(approxBytes / 1024),
            thumbnailDataUrl: thumb,
            mediumDataUrl: medium,
            largeDataUrl: large,
          });
        }
        const merged = [...items, ...next].slice(0, maxFiles);
        setItems(merged);
        onMediaReady(merged);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Media processing failed');
      } finally {
        setProcessing(false);
      }
    },
    [items, maxFiles, onMediaReady]
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: { 'image/jpeg': [], 'image/png': [], 'image/webp': [] },
    maxFiles,
  });

  const removeItem = (idx: number) => {
    const filtered = items.filter((_, i) => i !== idx);
    setItems(filtered);
    onMediaReady(filtered);
  };

  return (
    <div className="space-y-3">
      <div
        {...getRootProps()}
        className={`border border-dashed rounded-xl p-5 text-center cursor-pointer transition-colors ${
          isDragActive
            ? 'border-emerald-600 bg-emerald-50/50'
            : 'border-slate-300 bg-slate-50 hover:border-slate-400'
        }`}
      >
        <input {...getInputProps()} />
        <Upload className="w-5 h-5 mx-auto text-slate-500" />
        <p className="mt-2 text-sm font-medium text-slate-800">{label}</p>
        <p className="mt-1 text-xs text-slate-500">
          {processing
            ? 'Optimizing thumbnail, medium, and large variants...'
            : 'Drag and drop JPG, PNG, or WEBP up to 10MB · Auto-generates thumbnail, medium, and large variants'}
        </p>
      </div>

      {error && <p className="text-xs text-red-600">{error}</p>}

      {items.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {items.map((item, idx) => (
            <div
              key={`${item.name}-${idx}`}
              className="relative border border-slate-200 rounded-lg overflow-hidden bg-white"
            >
              <img
                src={item.thumbnailDataUrl}
                alt={item.name}
                className="w-full h-24 object-cover"
              />
              <button
                type="button"
                onClick={() => removeItem(idx)}
                aria-label="Remove image"
                className="absolute top-1.5 right-1.5 p-1 rounded-md bg-slate-900/75 text-white hover:bg-slate-900"
              >
                <X className="w-3.5 h-3.5" />
              </button>
              <div className="p-2 text-[11px] text-slate-600 flex items-center justify-between gap-1">
                <span className="truncate">{item.name}</span>
                <span className="inline-flex items-center gap-0.5 text-emerald-700 font-mono-num shrink-0">
                  <CheckCircle2 className="w-3 h-3" />
                  {item.optimizedSizeKb}KB
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
