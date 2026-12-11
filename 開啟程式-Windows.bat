@echo off
chcp 65001 > nul
cd /d "%~dp0"
title 毛語蒟蒻 PetLingo
echo.
echo   毛語蒟蒻 PetLingo｜幫毛孩把悄悄話說出來
echo   ==================================
echo.
netstat -ano | findstr /r /c:":5191 .*LISTENING" > nul
if not errorlevel 1 (
  echo   程式已經在執行中，直接打開瀏覽器。
  start "" http://localhost:5191/
  exit /b 0
)
if not exist "node_modules\" (
  echo   第一次執行，正在安裝需要的套件，請稍候...
  call npm install
  if errorlevel 1 (
    echo   安裝失敗。請先安裝 Node.js：https://nodejs.org/
    pause
    exit /b 1
  )
)
echo   正在啟動...瀏覽器會自動打開。
echo   要關閉程式，直接關掉這個黑色視窗。
echo.
start "" /b cmd /c "ping -n 4 127.0.0.1 > nul & start "" http://localhost:5191/"
call npx vite --port 5191 --strictPort
pause
