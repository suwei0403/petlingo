/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 本機覆蓋用的 Firebase 設定（選用），平常寫在 src/firebaseConfig.ts */
  readonly VITE_FIREBASE_API_KEY?: string
  readonly VITE_FIREBASE_AUTH_DOMAIN?: string
  readonly VITE_FIREBASE_PROJECT_ID?: string
  readonly VITE_FIREBASE_APP_ID?: string
  /** 填 1：連到本機的 Firebase 模擬器（測試用） */
  readonly VITE_FIREBASE_EMULATOR?: string
}
