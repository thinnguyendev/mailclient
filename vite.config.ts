import { defineConfig } from 'vite';

// Dev server: proxy JMAP to the mail server given in MAIL_SERVER_URL (e.g. https://mail.example.com).
export default defineConfig({
  build: { target: 'es2022', cssCodeSplit: false, reportCompressedSize: true },
  server: {
    proxy: process.env.MAIL_SERVER_URL ? { '/jmap': { target: process.env.MAIL_SERVER_URL, changeOrigin: true } } : undefined,
  },
});
