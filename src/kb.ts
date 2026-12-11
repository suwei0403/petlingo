// 動物行為學 RAG 專屬知識庫（本機版）。
// AI 只能根據「檢索到的這幾段」說明，並標出引用編號；沒有來源就不解讀。
import type { Species } from './store'

export interface Source { id: string; cite: string }
export const SOURCES: Record<string, Source> = {
  evangelista2019: { id: 'evangelista2019', cite: 'Evangelista MC, et al. (2019). Facial expressions of pain in cats: the development and validation of a Feline Grimace Scale. Scientific Reports, 9, 19128.' },
  wsava2022: { id: 'wsava2022', cite: 'Monteiro BP, et al. (2022). 2022 WSAVA guidelines for the recognition, assessment and treatment of pain. Journal of Small Animal Practice.' },
  kogan2024: { id: 'kogan2024', cite: 'Kogan L, et al. (2024). 可能暗示疼痛的行為：美國貓飼主的認知與獸醫就醫決策. Journal of Feline Medicine and Surgery.' },
  ellis2013: { id: 'ellis2013', cite: 'Ellis SLH, et al. (2013). AAFP and ISFM Feline Environmental Needs Guidelines. Journal of Feline Medicine and Surgery, 15, 219–230.' },
  cornell: { id: 'cornell', cite: 'Cornell Feline Health Center. Feline Hepatic Lipidosis（貓脂肪肝）衛教資料.' },
  beerda1998: { id: 'beerda1998', cite: 'Beerda B, et al. (1998). Behavioural, saliva cortisol and heart rate responses to different types of stimuli in dogs. Applied Animal Behaviour Science, 58, 365–381.' },
  shepherd2009: { id: 'shepherd2009', cite: 'Shepherd K. (2009). Behavioural medicine as an integral part of veterinary practice（犬隻攻擊行為階梯）. BSAVA Manual of Canine and Feline Behavioural Medicine, 2nd ed.' },
  reid2007: { id: 'reid2007', cite: 'Reid J, et al. (2007). Development of the short-form Glasgow Composite Measure Pain Scale (CMPS-SF). Animal Welfare, 16(S), 97–104.' },
  hall2020: { id: 'hall2020', cite: 'Hall EJ, Carter AJ, O’Neill DG. (2020). Incidence and risk factors for heat-related illness (heatstroke) in UK dogs under primary veterinary care in 2016. Scientific Reports, 10, 9128.' },
  beard2024: { id: 'beard2024', cite: 'Beard et al. (2024). 英國緊急獸醫照護中犬隻熱相關疾病的流行病學. Veterinary Record.' },
  janke2022: { id: 'janke2022', cite: 'Janke et al. (2022). 利用健康參數趨勢溝通伴侶動物健康資訊. Veterinary Record.' },
  wsavaNutri2011: { id: 'wsavaNutri2011', cite: 'Freeman L, et al. (2011). WSAVA Nutritional Assessment Guidelines. Journal of Small Animal Practice, 52, 385–396.' },
  lewis2020: { id: 'lewis2020', cite: 'Lewis P, et al. (2020). Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks. NeurIPS.' },
  team: { id: 'team', cite: 'PetLingo 團隊整理：一般居家照護原則（非單一文獻，僅作提醒用）。' },
}

export interface Passage { id: string; species: Species | 'both'; tags: string[]; title: string; text: string; src: string }

export const KB: Passage[] = [
  { id: 'K01', species: 'cat', tags: ['fgs'], title: 'FGS 五項表情指標', src: 'evangelista2019',
    text: 'Feline Grimace Scale（FGS）觀察貓咪臉部五個部位：耳朵位置、眼睛瞇緊程度、口鼻部緊繃、鬍鬚位置、頭部位置。每項 0～2 分（0＝沒有、1＝中度或不確定、2＝明顯），合計 0～10 分。' },
  { id: 'K02', species: 'cat', tags: ['fgs', 'fgs-high'], title: 'FGS 參考切點', src: 'evangelista2019',
    text: 'FGS 研究提出：總分達 4 分以上（滿分 10 分）時，建議重新評估是否需要止痛處置。此量表是為「急性疼痛」設計，並由受過訓練的人評分；飼主在家評分只能當作與獸醫溝通的參考。' },
  { id: 'K03', species: 'cat', tags: ['躲藏增加', '不太跳高', '梳理減少', '食慾下降', '活動減少', '如廁改變', '叫聲改變', '舔某處不停'], title: '貓咪疼痛常見的行為變化', src: 'wsava2022',
    text: 'WSAVA 疼痛指引指出，貓咪疼痛常以「行為改變」表現，例如：躲起來、活動量下降、不願跳上高處、理毛減少或只舔某一處、食慾下降、如廁習慣改變。貓咪較少用叫聲表達疼痛，因此要觀察「和平常相比」的改變。' },
  { id: 'K04', species: 'cat', tags: ['躲藏增加', '不太跳高', '活動減少', 'trend'], title: '飼主容易忽略細微疼痛行為', src: 'kogan2024',
    text: '針對 362 名貓飼主的研究顯示，許多可能暗示疼痛的細微行為容易被飼主忽略；用結構化方式觀察與記錄，有助於飼主辨識異狀、決定是否就醫，並改善與獸醫的溝通。' },
  { id: 'K05', species: 'cat', tags: ['躲藏增加', '家裡有變動', '有訪客或陌生人'], title: '躲藏也可能是面對壓力的正常反應', src: 'ellis2013',
    text: 'AAFP/ISFM 貓咪環境需求指引指出：貓需要安全的躲藏處，躲藏是牠們應對壓力的正常方式。搬家、新家具、訪客、新成員等環境改變都可能讓貓咪躲藏變多。因此躲藏增加要和「環境有沒有變動」及其他訊號一起看。' },
  { id: 'K06', species: 'cat', tags: ['食慾下降', 'food'], title: '貓咪不吃東西不宜久等', src: 'cornell',
    text: '康乃爾大學貓健康中心衛教資料提醒：貓咪若明顯減少進食或不吃東西，持續一段時間可能引發肝臟問題（脂肪肝），因此貓咪食慾明顯下降時，應儘早與獸醫聯絡，不宜在家長時間觀望。' },
  { id: 'K07', species: 'dog', tags: ['舔嘴', '身體壓低', '夾尾'], title: '狗狗面對壓力時的行為', src: 'beerda1998',
    text: '研究觀察狗狗面對突然或令其不適的刺激時，常出現身體姿勢壓低、舔嘴、尾巴下垂或夾起等行為；這些行為可作為「當下可能有壓力」的參考訊號。' },
  { id: 'K08', species: 'dog', tags: ['打哈欠', '迴避眼神', '舔嘴', '夾尾', '身體僵硬', '低吼'], title: '犬隻攻擊行為階梯', src: 'shepherd2009',
    text: '「攻擊行為階梯」說明狗狗在不舒服時，通常會先出現較低階的訊號：打哈欠、眨眼、舔鼻子、轉頭迴避、走開，再到壓低身體、夾尾、身體僵硬、瞪視，最後才是低吼、咬。尊重低階訊號、讓牠有空間離開，可避免情況升級。' },
  { id: 'K09', species: 'both', tags: ['舔嘴', '打哈欠', '剛吃完', '剛睡醒或想睡', '剛玩完', '天氣熱', '喘氣不停'], title: '同一個動作，情境不同意思就不同', src: 'team',
    text: '舔嘴可能只是剛吃完東西，打哈欠可能只是想睡，喘氣可能只是剛玩完或天氣熱。單一動作不能直接等於壓力或疾病，必須先排除這些日常情境，再看是否和其他訊號同時出現。' },
  { id: 'K10', species: 'dog', tags: ['身體僵硬', '不願走動', '舔咬某部位', '哀叫', '身體壓低'], title: '狗狗急性疼痛的觀察面向', src: 'reid2007',
    text: '格拉斯哥綜合疼痛量表簡版（CMPS-SF）觀察狗狗的叫聲、是否注意或舔咬某個部位、姿勢（僵硬、弓背）、活動意願（不願起身或走動）、對觸碰的反應及整體精神。這是獸醫臨床使用的量表，飼主觀察到這些變化時應告訴獸醫。' },
  { id: 'K11', species: 'dog', tags: ['天氣熱', '喘氣不停', 'outdoor', 'brachy'], title: '短吻犬與熱傷害', src: 'beard2024',
    text: '英國緊急獸醫照護資料中，167,751 隻犬有 384 件熱相關疾病事件，病例死亡率 26.56%；短吻犬發生熱相關疾病的機率為中等頭型犬的 4.21 倍。天氣熱時，短吻犬的外出與運動需要特別保守。' },
  { id: 'K12', species: 'dog', tags: ['天氣熱', 'outdoor', 'brachy'], title: '熱傷害的風險因素', src: 'hall2020',
    text: '英國初級獸醫照護資料分析發現，短吻犬、體重過重、年紀較大的狗狗，發生熱傷害的風險較高；而且運動是最常見的誘發情境，不只是待在炎熱的車內。' },
  { id: 'K13', species: 'both', tags: ['trend', 'baseline'], title: '長期趨勢很少在診間被討論', src: 'janke2022',
    text: '研究分析 917 次看診紀錄，只有 73 次討論到寵物的長期健康趨勢。把體重、食量等數據整理成趨勢，有助於飼主和獸醫溝通。' },
  { id: 'K14', species: 'both', tags: ['weight'], title: '體重是每次就診都該看的指標', src: 'wsavaNutri2011',
    text: 'WSAVA 營養評估指引建議，每次就診都應評估體重與體態分數；非預期的體重改變是需要和獸醫進一步討論的訊號。' },
  { id: 'K15', species: 'both', tags: ['water'], title: '飲水量改變', src: 'team',
    text: '飲水量明顯且持續地增加或減少，都可能和身體狀況有關，也可能只是天氣、飲食（乾糧／濕食）改變。若持續數天並伴隨其他變化，建議把紀錄帶給獸醫看。' },
  { id: 'K16', species: 'both', tags: ['general'], title: '個體基準＋多訊號原則', src: 'team',
    text: '每隻毛孩的「平常」都不一樣。PetLingo 先建立每隻毛孩自己的日常基準，單一數值改變只記錄不提醒；多項訊號同時偏離才提高提醒程度。所有說明都只是觀察整理，疾病判斷一律交給獸醫師。' },
  { id: 'K17', species: 'both', tags: ['general', 'rag'], title: '為什麼 AI 要先查資料', src: 'lewis2020',
    text: '檢索增強生成（RAG）讓語言模型先查找可信資料，再根據資料回答，並可追溯來源，能減少模型憑空猜測的情況。' },
]

export const CAT_SIGNALS = ['躲藏增加', '不太跳高', '梳理減少', '食慾下降', '活動減少', '如廁改變', '叫聲改變', '舔某處不停']
export const DOG_SIGNALS = ['舔嘴', '打哈欠', '迴避眼神', '夾尾', '身體僵硬', '身體壓低', '喘氣不停', '不願走動', '舔咬某部位', '低吼', '食慾下降', '活動減少']
export const CONTEXTS = ['剛吃完', '剛睡醒或想睡', '剛玩完', '天氣熱', '有訪客或陌生人', '家裡有變動', '剛看完獸醫或外出', '被摸或抱的時候']

export const FGS_ITEMS = [
  { name: '耳朵位置', d: ['朝前、立起', '稍微分開', '平貼、向外轉'] },
  { name: '眼睛瞇緊', d: ['睜開', '半瞇', '瞇成一條線'] },
  { name: '口鼻緊繃', d: ['放鬆、圓', '稍微緊繃', '緊繃、變橢圓'] },
  { name: '鬍鬚位置', d: ['自然放鬆、彎曲', '稍微彎曲或伸直', '僵直、向前'] },
  { name: '頭部位置', d: ['高於肩膀', '與肩膀同高', '低於肩膀、下垂'] },
]

/** 依勾選的訊號、情境、基準偏離，找出最相關的幾段（本機關鍵詞檢索） */
export function retrieve(species: Species, tags: string[], k = 5): Passage[] {
  const want = new Set(tags)
  const scored = KB.filter((p) => p.species === 'both' || p.species === species).map((p) => {
    const hit = p.tags.filter((t) => want.has(t)).length
    return { p, score: hit * 2 + (p.species === species ? 0.5 : 0) }
  })
  const top = scored.filter((x) => x.score >= 2).sort((a, b) => b.score - a.score).slice(0, k - 1).map((x) => x.p)
  // 一律附上「個體基準＋多訊號原則」
  const general = KB.find((p) => p.id === 'K16')!
  return [...top, general]
}
