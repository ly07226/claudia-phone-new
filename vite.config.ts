import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
  plugins: [react(), tailwindcss(), {name:'netease-local-api',configureServer(server){server.middlewares.use('/api/music',async(req,res)=>{try{
    // Same handler as Vercel; dev receives the original path for URL parameters.
    // @ts-expect-error JavaScript server handler is intentionally not bundled into the browser.
    const {default:handler}=await import('./api/music.js');await handler(req,res);
  }catch{res.statusCode=500;res.end(JSON.stringify({code:'LOCAL_API',message:'本地音乐服务未能启动。'}));}});}}],
  // Tailwind registers candidate-source dependencies beyond application code.
  // Reports and browser artifacts must not destroy an in-flight test document.
  // Real src/HTML/CSS changes retain their normal HMR/reload behavior.
  server: {watch: {ignored: ['**/docs/**', '**/artifacts/**', '**/test-results/**', '**/playwright-report/**']}},
});
