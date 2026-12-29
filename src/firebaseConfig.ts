// Firebase 網頁應用程式設定（Google 登入、雲端備份用）。
// 從 Firebase 主控台 →「專案設定」→「一般」→「你的應用程式」→ 網頁應用程式的 firebaseConfig 複製過來。
// 這些值本來就會出現在網頁裡，不是密碼，可以放進 GitHub；真正保護資料的是 firestore.rules。
// apiKey 留空＝不開啟 Google 登入，其他功能照常。
export const firebaseConfig = {
  apiKey: 'AIzaSyB28DFD1n5DEm1f0b1qHMEy_Yi0YAhvk_0',
  authDomain: 'petlingo-ee81f.firebaseapp.com',
  projectId: 'petlingo-ee81f',
  appId: '1:412718128748:web:14a90e7d1a37e2b9d14249',
}
