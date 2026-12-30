# Benchmark

These numbers come from WWDB's simulators at an assumed 120 ms a request, not from the real platforms, and were written by `node scripts/benchmark.mjs`. Each cell shows requests / time, with a new browser that is already connected. Slowest first, by the time to store 1 GB within the daily caps. The two 1 GB columns ignore each platform's total limit, which is far below 1 GB, and "pieces per byte" is for the largest record, encryption included.

| Platform | Set up | Save 50 B | Save the largest | Read 50 B | Read the largest | Delete the largest | Pieces per byte | 1 GB, nonstop | 1 GB, within WWDB’s daily caps |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| YouTube | 28 / 6.4 s | 90 / 10.8 s | 100 B: 147 / 17.6 s | 3 / 0.4 s | 4 / 0.5 s | 2 / 0.2 s | 1.38 videos | 6 years | 22,627 years (121 B a day) |
| Trello | 65 / 14.1 s | 165 / 20.6 s | 193 B: 425 / 53.1 s | 2 / 0.3 s | 2 / 0.3 s | 3 / 0.4 s | 2.16 cards | 9 years | 1,338 years (2,046 B a day) |
| Google Calendar | 28 / 10.2 s | 88 / 26.2 s | 128 B: 166 / 51.1 s | 3 / 0.4 s | 3 / 0.4 s | 4 / 0.5 s | 1.23 meetings | 13 years | 713 years (3,840 B a day) |
| Lichess | 13 / 4.6 s | 6 / 0.7 s | 4,096 B: 6 / 0.7 s | 2 / 0.2 s | 2 / 0.2 s | 31 / 3.7 s | 1.85 moves | 2.0 days | 668 years (4,096 B a day) |
| Google Sheets | 5 / 3.6 s | 5 / 0.6 s | 4,096 B: 5 / 0.6 s | 3 / 0.4 s | 3 / 0.4 s | 3 / 0.4 s | 0.34 cells | 1.7 days | 668 years (4,096 B a day) |
