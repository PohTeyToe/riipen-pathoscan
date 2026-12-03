// The bulk reader: a page for a laptop that reads a folder of tube photos with the field app's reader. Linked
// from nowhere in the field app, and outside its service worker. Every photo stays in this browser.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/archivo/wdth.css'
import '../app/app.css'
import './bulk.css'
import { Bulk } from './Bulk'
import { start } from './start'
import { work } from './work'

const root = createRoot(document.getElementById('root')!)
void start(work).then((got) =>
  root.render(
    <StrictMode>
      {'refused' in got ? (
        <main className="bulk stopped">
          <h1>
            <span className="brand">PathoScan</span> Bulk reader
          </h1>
          <p className="alert" role="alert">
            {got.refused}
          </p>
        </main>
      ) : (
        <Bulk batch={got} />
      )}
    </StrictMode>,
  ),
)
