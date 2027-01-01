import { createRoot } from 'react-dom/client'
import { startCloud } from './cloud'
import './styles.css'
import './styles/home.css'
import './styles/sense.css'
import './styles/camera.css'
import './styles/decode.css'
import './styles/care.css'

// 先確認登入身分，再讀取這個帳號的本機紀錄、知識庫與分享清單。
const root = createRoot(document.getElementById('root')!)
root.render(<p className="login-wait" role="status">正在開啟 PetLingo…</p>)
startCloud().then(() => import('./App')).then(({ default: App }) => {
  root.render(<App />)
}).catch(() => {
  root.render(<p role="alert">無法開啟 PetLingo，請檢查網路及瀏覽器儲存權限後重試。</p>)
})
