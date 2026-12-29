import { startBunServer } from './bootstrap.ts'
import { loadExtensions } from './extensions.ts'

const extensions = await loadExtensions(process.env.TECHSPAR_EXTENSIONS)
await startBunServer({ extensions })
