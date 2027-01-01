# PetLingo 學生登入

同一台電腦輪流展示時，每位同學用完都要到「設定」按「登出」。如果有人忘記登出，下一位開啟網頁時仍可能看到他的紀錄。需要更完整的隔離時，請分開使用瀏覽器設定檔。

| 選擇 | 毛孩紀錄 | 換裝置時 |
| --- | --- | --- |
| 用 Google 帳號登入 | 依 Firebase 帳號同步 | 用相同 Google 帳號登入 |
| 匿名登入 | Firebase 建立匿名身分，毛孩紀錄只存在這個瀏覽器 | 登出前到「設定 → 資料」匯出備份 |
| 用 Email 和密碼登入 | 依 Firebase 帳號同步 | 使用相同帳號與密碼 |
| 本機訪客模式 | 共用這個瀏覽器的訪客紀錄 | 不適合在共用電腦上存個人資料 |

匿名登入需要網路。再次匿名登入會得到新的身分。登入 Google 時，程式不會把訪客或匿名紀錄自動合併進 Google 帳號。若要轉移，請先匯出備份。匯入會取代目標帳號的現有資料，請先另外備份。

## 發布前檢查

1. 在 Firebase Authentication 的「登入方式」確認已啟用 Google 與 Anonymous，確認網域已獲授權。保留原本的 Email／密碼設定。
2. 建置時提供 Firebase 網頁應用程式的 VITE_FIREBASE_API_KEY、VITE_FIREBASE_PROJECT_ID、VITE_FIREBASE_AUTH_DOMAIN 及 VITE_FIREBASE_APP_ID。正式發布請勿設定 VITE_FIREBASE_EMULATOR。請勿將服務帳號私鑰放入前端。
3. 檢查 Firestore 規則只允許本人存取自己的資料。網頁透過網域開啟，使用區網 IP 的樹莓派版仍保留本機模式。
4. 在測試環境分別使用匿名、Google 測試帳號和訪客模式。確認暱稱、毛孩紀錄、分享清單和知識庫彼此分開。共用電腦展示時，Google 選擇帳號的視窗可能顯示個人資訊，請暫停投影。

## 本機驗證

使用 Node 24 安裝相依套件後，執行 `npm run build` 和 `node --test tests/login-storage.test.mjs`。若要驗證登入，請用 Firebase Authentication 及 Firestore 模擬器，專案設為 demo-petlingo，連接埠分別為 9099 和 8080。將測試用的 VITE_FIREBASE_PROJECT_ID 設成 demo-petlingo，VITE_FIREBASE_API_KEY 與 VITE_FIREBASE_APP_ID 使用示範值，VITE_FIREBASE_AUTH_DOMAIN 設為 demo-petlingo.firebaseapp.com，VITE_FIREBASE_EMULATOR 設為 1。執行 `npm run dev`，以 localhost 開啟網頁。Google 測試使用模擬器產生的虛擬身分。
