import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
export default defineConfig(({mode})=>({base:'./',plugins:[react(),tailwind()],define:{__GATEWAY_BUILD__:JSON.stringify(mode==='gateway'),__PAGES_DEMO__:JSON.stringify(mode==='pages-demo')}}));
