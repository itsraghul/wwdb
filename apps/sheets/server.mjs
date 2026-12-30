// Serves the Google Sheets app at http://localhost:5173 and nothing else.
import { serve } from '../../scripts/serve.mjs';
export const server = serve({
  port: process.env.PORT ?? 5173, page: 'apps/sheets/index.html', folders: ['apps/sheets', 'src'],
  signsIn: { 'apps/sheets/index.html': ['https://sheets.googleapis.com/v4/', 'https://www.googleapis.com/drive/v3/'] },
});
