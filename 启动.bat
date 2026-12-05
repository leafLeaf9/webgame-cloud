@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 22 LTS or Node.js 24 LTS first.
  pause
  exit /b 1
)
if not exist node_modules (
  call npm ci
  if errorlevel 1 goto failure
)
if not exist dist\index.html (
  call npm run build
  if errorlevel 1 goto failure
)
echo Open http://127.0.0.1:3210 in your browser.
call npm start
goto end
:failure
echo Startup failed. See the error above.
:end
pause
