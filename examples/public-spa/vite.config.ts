import { defineConfig } from 'vite'
import { voidPlugin } from 'void'
import { cdtPlugin } from 'void-plugin-cdt'

export default defineConfig(({ mode }) => ({
  plugins: [
    voidPlugin(),
    cdtPlugin({
      // Only public files in this demo. Use 'preserve' for protected routes.
      routing: 'public-spa',
      shared: 'shared',
      previousDir: mode === 'v2' ? '.cdt-v1' : undefined,
    }),
  ],
  define: { __RELEASE__: JSON.stringify(mode === 'v2' ? 'v2' : 'v1') },
  environments: {
    client: {
      build: {
        rollupOptions: {
          output: {
            manualChunks(id) {
              if (id.endsWith('/glossary.json')) return 'shared'
            },
          },
        },
      },
    },
  },
}))
