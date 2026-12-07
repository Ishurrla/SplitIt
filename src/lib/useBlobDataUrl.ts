import { useEffect, useState } from 'react'

/**
 * A photo Blob as a data: URL an <img> can show, or null while it is being read. Read with a
 * FileReader, so there is no object URL to revoke (and none to revoke too early when React runs
 * effects twice in development). Receipt photos are at most 260 KB, so this is cheap.
 */
export function useBlobDataUrl(blob: Blob | null | undefined): string | null {
  const [read, setRead] = useState<{ blob: Blob; url: string } | null>(null)
  useEffect(() => {
    if (!blob) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') setRead({ blob, url: reader.result })
    }
    reader.readAsDataURL(blob)
    return () => {
      reader.abort()
    }
  }, [blob])
  // Never show the previous photo's URL for a new one.
  return blob && read?.blob === blob ? read.url : null
}
