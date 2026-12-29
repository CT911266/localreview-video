@echo off
setlocal
chcp 65001 >nul
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo 未找到 Node.js，请先安装 Node.js 22 或更高版本。
  pause
  exit /b 1
)
node.exe -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"
if errorlevel 1 (
  echo 请使用 Node.js 22 或更高版本。
  pause
  exit /b 1
)
node.exe "%~dp0server.mjs"
set "result=%errorlevel%"
if not "%result%"=="0" pause
exit /b %result%
