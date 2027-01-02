# Benchmark

These numbers come from WWDB's simulators at an assumed 120 ms a request, not from the real platforms, and were written by `node scripts/benchmark.mjs`. Each cell shows requests / time, with a new browser that is already connected. Slowest first, by the time to store 1 GB within the daily caps. The two 1 GB columns ignore each platform's total limit, which is far below 1 GB, and "pieces per byte" is for the largest record, encryption included.

| Platform | Set up | Save 50 B | Save the largest | Read 50 B | Read the largest | Delete the largest | Pieces per byte | 1 GB, nonstop | 1 GB, within WWDB’s daily caps |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| YouTube | 28 / 6.4 s | 90 / 10.8 s | 100 B: 147 / 17.6 s | 3 / 0.4 s | 4 / 0.5 s | 2 / 0.2 s | 1.38 videos | 6 years | 22,627 years (121 B a day) |
| Visualizer | 10 / 4.2 s | 8 / 59.8 s | 200 B: 8 / 59.8 s | 2 / 0.2 s | 2 / 0.2 s | 2 / 0.2 s | 0.58 samples | 9 years | 3,422 years (800 B a day) |
| Habitica | 9 / 4.1 s | 9 / 1.1 s | 128 B: 9 / 1.1 s | 2 / 0.2 s | 2 / 0.2 s | 32 / 1.0 min | 0.21 rewards | 97.7 days | 2,674 years (1,024 B a day) |
| Trello | 65 / 14.1 s | 165 / 20.6 s | 193 B: 425 / 53.1 s | 2 / 0.3 s | 2 / 0.3 s | 3 / 0.4 s | 2.16 cards | 9 years | 1,338 years (2,046 B a day) |
| Todoist | 32 / 9.8 s | 12 / 1.4 s | 90 B: 12 / 1.4 s | 5 / 0.6 s | 5 / 0.6 s | 6 / 0.7 s | 0.46 chores | 185.2 days | 1,337 years (2,048 B a day) |
| Google Calendar | 28 / 10.2 s | 88 / 26.2 s | 128 B: 166 / 51.1 s | 3 / 0.4 s | 3 / 0.4 s | 4 / 0.5 s | 1.23 meetings | 13 years | 713 years (3,840 B a day) |
| Online-Go | 11 / 14.2 s | 10 / 12.2 s | 160 B: 10 / 12.2 s | 2 / 2.4 s | 2 / 2.4 s | 6 / 7.3 s | 0.01 stones | 2 years | 669 years (4,094 B a day) |
| GitHub | 14 / 9.3 s | 14 / 6.3 s | 200 B: 14 / 6.3 s | 3 / 0.4 s | 3 / 0.4 s | 5 / 0.6 s | 9.32 files | 1 years | 668 years (4,096 B a day) |
| Google Drive | 12 / 4.4 s | 29 / 3.5 s | 256 B: 63 / 7.6 s | 6 / 0.7 s | 6 / 0.7 s | 10 / 1.2 s | 0.19 folders | 341.8 days | 668 years (4,096 B a day) |
| Google Forms | 8 / 4.0 s | 14 / 1.7 s | 128 B: 14 / 1.7 s | 5 / 0.6 s | 5 / 0.6 s | 6 / 0.7 s | 1.23 questions | 151.9 days | 668 years (4,096 B a day) |
| Google Slides | 15 / 4.8 s | 18 / 2.2 s | 512 B: 18 / 2.2 s | 5 / 0.6 s | 5 / 0.6 s | 6 / 0.7 s | 0.53 shapes | 48.8 days | 668 years (4,096 B a day) |
| Lichess | 13 / 4.6 s | 6 / 0.7 s | 4,096 B: 6 / 0.7 s | 2 / 0.2 s | 2 / 0.2 s | 31 / 3.7 s | 1.85 moves | 2.0 days | 668 years (4,096 B a day) |
| Google Sheets | 5 / 3.6 s | 5 / 0.6 s | 4,096 B: 5 / 0.6 s | 3 / 0.4 s | 3 / 0.4 s | 3 / 0.4 s | 0.34 cells | 1.7 days | 668 years (4,096 B a day) |
