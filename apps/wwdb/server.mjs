// Serves the product site at http://localhost:5175, the app at /app.html, and nothing else.
import { serve } from '../../scripts/serve.mjs';
serve({
  port: 5175,
  page: 'apps/site/index.html',
  pages: {
    '/app.html': 'apps/wwdb/index.html',
    '/callback.html': 'apps/wwdb/callback.html', // Lichess, Trello and Online-Go send the login popup here
    '/privacy.html': 'apps/wwdb/privacy.html',
  },
  folders: ['apps/site', 'apps/wwdb', 'apps/sheets/src', 'apps/forms/src', 'apps/lichess/src', 'apps/trello/src', 'apps/calendar/src', 'apps/youtube/src', 'apps/ogs/src', 'apps/visualizer/src', 'src', 'sim'],
  files: ['node_modules/chess.js/dist/esm/chess.js'],
});
