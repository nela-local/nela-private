import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // Prefer TypeScript sources when a leftover compiled .js sits beside them.
    extensions: [".mjs", ".mts", ".ts", ".tsx", ".js", ".jsx", ".json"],
  },
  server: {
    watch: {
      ignored: ['**/src-tauri/**'],
    },
    warmup: {
      clientFiles: [
        './src/main.tsx',
        './src/App.tsx',
        './src/components/ChatWindow.tsx',
        './src/components/MarkdownRenderer.tsx',
      ],
    },
  },
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'zustand',
      'lucide-react',
      '@tanstack/react-virtual',
      '@tauri-apps/api',
      'react-markdown',
      'remark-gfm',
      'remark-math',
      'rehype-katex',
      'rehype-highlight',
      'rehype-raw',
    ],
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/echarts") || id.includes("echarts-for-react")) {
            return "echarts";
          }
          if (id.includes("node_modules/pdfjs-dist")) {
            return "pdfjs";
          }
          if (id.includes("node_modules/@xyflow")) {
            return "xyflow";
          }
          if (id.includes("node_modules/docx-preview") || id.includes("node_modules/docx")) {
            return "docx";
          }
          if (
            id.includes("node_modules/pptxgenjs") ||
            id.includes("node_modules/jspdf") ||
            id.includes("node_modules/jszip") ||
            id.includes("node_modules/html-to-image")
          ) {
            return "deck-export";
          }
          if (id.includes("node_modules/highlight.js") || id.includes("node_modules/lowlight")) {
            return "highlight";
          }
          if (id.includes("node_modules/katex")) {
            return "katex";
          }
        },
      },
    },
  },
})
