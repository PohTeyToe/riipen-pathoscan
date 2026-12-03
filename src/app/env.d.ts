/** The build's id: APP_BUILD, else the commit. Set in vite.config.ts. */
declare const __APP_BUILD__: string
/** The server sync uses, set in vite.config.ts from VITE_SYNC_URL and VITE_SYNC_KEY. Null: sync is off. */
declare const __SYNC__: { url: string; key: string } | null
