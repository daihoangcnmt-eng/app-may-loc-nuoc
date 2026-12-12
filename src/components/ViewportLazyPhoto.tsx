import { useEffect, useRef, useState } from 'react';
import { CloudDownload, Image as ImageIcon, Loader2 } from 'lucide-react';
import type { JobPhoto } from '../types/models';
import { ensurePhotoBlobLoaded } from '../utils/syncEngine';

interface ViewportLazyPhotoProps {
  photo: JobPhoto;
  alt: string;
  className?: string;
  /** Bỏ qua chờ cuộn (dùng khi xem ảnh toàn màn hình trong Lightbox) */
  eager?: boolean;
}

/**
 * Hiển thị ảnh tải lười thực sự theo khung nhìn (IntersectionObserver):
 * chỉ tạo ObjectURL / tải từ Drive khi người dùng cuộn gần tới ảnh để mượt trên máy tầm trung.
 */
export function ViewportLazyPhoto({
  photo,
  alt,
  className = '',
  eager = false,
}: ViewportLazyPhotoProps) {
  const holderRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(eager);
  const [url, setUrl] = useState('');
  const [loadingRemote, setLoadingRemote] = useState(false);

  useEffect(() => {
    if (eager || inView) return;
    const node = holderRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '180px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [eager, inView]);

  useEffect(() => {
    if (!inView) return;
    let cancelled = false;

    if (photo.blob) {
      const objectUrl = URL.createObjectURL(photo.blob);
      setUrl(objectUrl);
      return () => {
        URL.revokeObjectURL(objectUrl);
      };
    }

    setLoadingRemote(true);
    void ensurePhotoBlobLoaded(photo)
      .then((blob) => {
        if (cancelled || !blob) return;
        const objectUrl = URL.createObjectURL(blob);
        setUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return objectUrl;
        });
      })
      .finally(() => {
        if (!cancelled) setLoadingRemote(false);
      });

    return () => {
      cancelled = true;
    };
  }, [inView, photo.id, photo.blob]);

  useEffect(() => {
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [url]);

  if (url) {
    return (
      <img
        src={url}
        alt={alt}
        loading="lazy"
        decoding="async"
        className={className}
      />
    );
  }

  return (
    <div
      ref={holderRef}
      className={`flex flex-col items-center justify-center gap-1 bg-slate-100 text-slate-400 ${className}`}
    >
      {!inView ? (
        <ImageIcon className="h-4 w-4 opacity-50" />
      ) : loadingRemote ? (
        <Loader2 className="h-5 w-5 animate-spin text-sky-600" />
      ) : (
        <CloudDownload className="h-5 w-5" />
      )}
      {inView && (
        <span className="px-1 text-center text-[10px] font-semibold">
          {loadingRemote ? 'Đang tải...' : 'Cần mạng'}
        </span>
      )}
    </div>
  );
}
