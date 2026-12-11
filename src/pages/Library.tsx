import { useState } from 'react'
import { addDoc, expandQuery, removeDoc, searchDocs, updateDoc, useDocs, type UserDoc } from '../docs'
import { excerpt } from '../decode'
import { KB, SOURCES } from '../kb'
import { Section } from '../ui'

const SP: Record<UserDoc['species'], string> = { both: '貓狗都適用', cat: '貓', dog: '狗' }

export default function Library() {
  const d = useDocs()
  const [species, setSpecies] = useState<UserDoc['species']>('both')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [q, setQ] = useState('躲藏增加 食慾下降')
  const [qs, setQs] = useState<'cat' | 'dog' | ''>('')

  const upload = async (files: FileList | null) => {
    if (!files?.length) return
    setErr('')
    for (const f of Array.from(files)) {
      setBusy(`正在讀取《${f.name}》…`)
      try { await addDoc(f, species) } catch (e) { setErr(`《${f.name}》：${e instanceof Error ? e.message : '讀取失敗'}`) }
    }
    setBusy('')
  }
  const query = expandQuery(q.split(/\s+/).filter(Boolean))
  const hits = q.trim() ? searchDocs(query, 6, qs || undefined) : []

  return (
    <div className="grid2">
      <div>
        <Section title="📚 我的動物行為學文件">
          <p className="small">上傳論文、獸醫衛教、行為學書籍的 PDF／Word／文字檔。系統會把文件切成小段存起來；「毛語解碼」判讀時，會先從這些段落找出最相關的幾段，AI 只能根據找到的段落說明，並標出是哪份文件第幾頁。</p>
          <p className="muted small">這叫 RAG（檢索增強生成）：不是重新訓練 AI，而是「每次回答前先查你的資料」。好處是可以追溯來源、隨時增刪文件。文件只存在這台電腦的瀏覽器裡。</p>
          <div className="row wrap">
            <span className="small">這份文件適用：</span>
            {(['both', 'cat', 'dog'] as const).map((s) => <button key={s} className={'tool' + (species === s ? ' on' : '')} onClick={() => setSpecies(s)}>{SP[s]}</button>)}
          </div>
          <div className="row">
            <label className={'btn' + (busy ? ' disabled' : '')}>＋ 上傳文件（可多選）<input type="file" multiple hidden accept=".pdf,.docx,.txt,.md" disabled={!!busy} onChange={(e) => { upload(e.target.files); e.target.value = '' }} /></label>
            <span className="small muted">{busy}</span>
          </div>
          {err && <p className="flag small">{err}</p>}
          <p className="muted small">掃描成圖片的 PDF 讀不到文字；請用可以選取文字的 PDF。英文論文也可以，系統會用中英對照的關鍵詞去找。</p>
        </Section>

        <Section title={`已加入的文件（${d.docs.length} 份，共 ${d.n} 段）`}>
          {!d.ready && <p className="muted small">讀取中…</p>}
          {d.ready && !d.docs.length && <p className="muted small">還沒有上傳文件。目前只使用內建的 {KB.length} 段知識。</p>}
          {d.docs.map((doc) => (
            <div key={doc.id} className="doc">
              <span className="tag">{doc.id}</span>
              <div className="grow">
                <b>{doc.title}</b>
                <div className="muted small">{doc.name}・{doc.chunks} 段・{Math.round(doc.chars / 100) / 10} 千字</div>
              </div>
              <select style={{ width: 'auto' }} value={doc.species} onChange={(e) => updateDoc(doc.id, { species: e.target.value as UserDoc['species'] })}>
                {(['both', 'cat', 'dog'] as const).map((s) => <option key={s} value={s}>{SP[s]}</option>)}
              </select>
              <button className="link danger" onClick={() => confirm(`移除《${doc.title}》？`) && removeDoc(doc.id)}>移除</button>
            </div>
          ))}
        </Section>

        <Section title={`內建知識（${KB.length} 段）`}>
          <details>
            <summary className="small">展開看內建的段落與出處</summary>
            <ol className="small">{KB.map((k) => <li key={k.id}><b>[{k.id}] {k.title}</b>：{k.text}<br /><span className="muted">{SOURCES[k.src].cite}</span></li>)}</ol>
          </details>
        </Section>
      </div>

      <div>
        <Section title="🔍 試試看：查詢我的文件">
          <p className="muted small">輸入行為（用空格分開），看看系統會找到哪些段落。這就是毛語解碼時「查資料」那一步。</p>
          <div className="row">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="例如：躲藏增加 不太跳高" />
            <select style={{ width: 'auto' }} value={qs} onChange={(e) => setQs(e.target.value as 'cat' | 'dog' | '')}><option value="">全部</option><option value="cat">貓</option><option value="dog">狗</option></select>
          </div>
          <p className="muted small">實際查詢詞（含同義詞）：{query}</p>
          {q.trim() && !hits.length && <p className="muted">{d.n ? '沒有找到相關段落。' : '先上傳文件才查得到。'}</p>}
          {hits.map((h) => (
            <div key={h.chunk.id} className="hit">
              <div><span className="tag">{h.chunk.id}</span> <b>《{h.doc.title}》{h.chunk.page ? `第 ${h.chunk.page} 頁` : ''}</b> <span className="muted small">相關度 {h.score.toFixed(1)}</span></div>
              <p className="small"><mark>{excerpt(h.chunk.text, query)}</mark></p>
              <details><summary className="small muted">整段</summary><p className="small">{h.chunk.text}</p></details>
            </div>
          ))}
        </Section>
      </div>
    </div>
  )
}
