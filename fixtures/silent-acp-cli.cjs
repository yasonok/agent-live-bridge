'use strict';
// A fake agent CLI that never answers. Used to test the request timeout.

process.stdin.resume();
setInterval(() => {}, 1000);
