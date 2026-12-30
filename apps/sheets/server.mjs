// Serves the Google Sheets app at http://localhost:5173 and nothing else.
import { serve } from '../../scripts/serve.mjs';
serve({ port: 5173, page: 'apps/sheets/index.html', folders: ['apps/sheets', 'src'] });
