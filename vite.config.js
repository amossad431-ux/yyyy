import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

// Only for the Cloudflare deployment. The app serves public/ itself, so it is not copied here.
export default defineConfig({ publicDir: false, plugins: [cloudflare()] });
