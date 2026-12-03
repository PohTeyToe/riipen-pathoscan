// The bulk reader: a page for a laptop that reads a folder of tube photos with the field app's reader. Linked
// from nowhere in the field app, and outside its service worker. Every photo stays in this browser.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/archivo/wdth.css'
import '../app/app.css'
import './bulk.css'
import { Batch, Db } from './batch'
import { Bulk } from './Bulk'
import { work } from './work'

const batch = new Batch(new Db(), work)
void batch.load()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Bulk batch={batch} />
  </StrictMode>,
)
