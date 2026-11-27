/** Node resolves the app's `./x.js` specifiers to TypeScript sources, and the
 *  Worker's `import PWA_HTML from "./pwa.html"` (a wrangler text module) to a
 *  stub, so the engine itself can be imported by a test. */
const ASSET = /\.(html|txt|png|ico|svg|jpe?g|webp|gif|woff2?|ttf)$/i
export async function resolve(specifier, context, next) {
  if (ASSET.test(specifier)) {
    return {
      url: 'data:text/javascript,export default "stub"',
      shortCircuit: true,
    }
  }
  try {
    return await next(specifier, context)
  } catch (error) {
    if (/\.js$/.test(specifier)) return next(specifier.replace(/\.js$/, '.ts'), context)
    throw error
  }
}
