@echo off
title 毛語蒟蒻 PetLingo - 設定 AI 中繼伺服器（Cloudflare）
cd /d "%~dp0"
echo.
echo ================================================
echo   毛語蒟蒻 PetLingo：設定網頁版的 Claude 中繼伺服器
echo ================================================
echo.
echo [1/4] 登入 Cloudflare（會開瀏覽器，請按 Allow 允許）
call npx wrangler whoami | findstr /c:"You are logged in" >nul
if errorlevel 1 call npx wrangler login
if errorlevel 1 goto fail
echo.
echo [2/4] 上傳中繼伺服器程式
echo   （第一次使用會請你取一個 workers.dev 子網域名稱，建議輸入 suwei0403）
call npx wrangler deploy -c worker\wrangler.toml
if errorlevel 1 goto fail
echo.
echo [3/4] 要設定或更換 Claude API 金鑰嗎？
choice /c YN /m "按 Y 設定、按 N 跳過"
if errorlevel 2 goto code
echo   請貼上金鑰（sk-ant- 開頭；貼上時畫面不會顯示），再按 Enter：
call npx wrangler secret put ANTHROPIC_API_KEY -c worker\wrangler.toml
if errorlevel 1 goto fail
:code
echo.
echo [4/4] 要設定或更換「AI 通行碼」嗎？（學生在網頁「設定」頁輸入的密碼）
choice /c YN /m "按 Y 設定、按 N 跳過"
if errorlevel 2 goto done
echo   請輸入你想用的通行碼（建議 8 個字以上，畫面不會顯示），再按 Enter：
call npx wrangler secret put ACCESS_CODE -c worker\wrangler.toml
if errorlevel 1 goto fail
:done
echo.
echo 完成！請把上面「https://petlingo-ai.....workers.dev」那行網址告訴 Claude。
echo.
pause
exit /b 0
:fail
echo.
echo 失敗了，請把這個視窗的畫面截圖給 Claude 看。
echo.
pause
exit /b 1
