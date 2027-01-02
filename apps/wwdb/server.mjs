// Serves the product site at http://localhost:5175, the app at /app.html, and nothing else.
import { serve } from '../../scripts/serve.mjs';
export const server = serve({
  port: process.env.PORT ?? 5175,
  page: 'apps/site/index.html',
  pages: {
    '/app.html': 'apps/wwdb/index.html',
    '/callback.html': 'apps/wwdb/callback.html', // Lichess, Trello and Online-Go send the login popup here
    '/privacy.html': 'apps/wwdb/privacy.html',
  },
  folders: ['apps/site', 'apps/wwdb', 'apps/sheets/src', 'apps/forms/src', 'apps/lichess/src', 'apps/trello/src', 'apps/calendar/src', 'apps/youtube/src', 'apps/ogs/src', 'apps/visualizer/src', 'apps/slides/src', 'apps/drive/src', 'apps/todoist/src', 'apps/habitica/src', 'apps/github/src', 'src', 'sim'],
  // YouTube, Visualizer and Habitica are missing because real accounts are off for them. Add an address here to switch one on.
  signsIn: {
    'apps/wwdb/index.html': [
      'https://lichess.org/api/', 'https://api.trello.com/1/', 'https://online-go.com/api/v1/', 'https://online-go.com/oauth2/',
      'https://sheets.googleapis.com/v4/', 'https://forms.googleapis.com/v1/', 'https://www.googleapis.com/drive/v3/', 'https://www.googleapis.com/calendar/v3/',
      'https://slides.googleapis.com/v1/', 'https://api.todoist.com/api/v1/', 'https://api.github.com/',
    ],
  },
  files: ['node_modules/chess.js/dist/esm/chess.js'],
});
