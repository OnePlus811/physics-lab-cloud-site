@echo off
cd /d %~dp0
if not exist node_modules call npm install
set PORT=8788
set HOST=127.0.0.1
node server.js
pause