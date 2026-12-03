import { useRef, type ReactNode } from 'react'

/**
 * A button that opens the browser's file picker: a real button, so a keyboard reaches it, over a file input
 * the page never shows. `folder` picks a folder, and every photo in it.
 */
export function Pick({ children, accept, multiple, folder, onFiles }: { children: ReactNode; accept?: string; multiple?: boolean; folder?: boolean; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <button type="button" onClick={() => input.current?.click()}>
        {children}
      </button>
      <input
        ref={(el) => {
          input.current = el
          if (folder) el?.setAttribute('webkitdirectory', '')
        }}
        type="file"
        hidden
        tabIndex={-1}
        accept={accept}
        multiple={multiple}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ''
          if (files.length) onFiles(files)
        }}
      />
    </>
  )
}
