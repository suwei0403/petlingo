@echo off
cd /d "%~dp0"
title 更新 PetLingo 網頁
echo.
echo   更新 GitHub 網頁：https://suwei0403.github.io/petlingo/
echo   ================================================
echo.
echo   [1/2] 編譯中...
call npm run build
if errorlevel 1 goto fail
echo.
echo   [2/2] 上傳到 GitHub...
cd dist
type nul > .nojekyll
if exist ".git" rmdir /s /q ".git"
git init -q -b gh-pages
git add -A
git -c user.name=suwei0403 -c user.email=58391886+suwei0403@users.noreply.github.com commit -qm "Deploy"
git push -f https://github.com/suwei0403/petlingo.git gh-pages
if errorlevel 1 goto fail
rmdir /s /q ".git"
cd ..
echo.
echo   完成！大約 1 分鐘後網頁會更新（手機若沒變，重新整理一下）。
echo.
pause
exit /b 0
:fail
echo.
echo   失敗了。請把這個視窗的畫面截圖給 Claude。
echo.
pause
exit /b 1
