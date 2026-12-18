const APP_VER = 'js-v119';
const fallbackLocation = [38.2688, 140.8721]; // 仙台市（宮城県庁）
const fallbackZoom = 10;
const currentLocationZoom = 15;
const _isMobile = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const gsiAttribution =
  '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>';

const map = L.map("map", { zoomControl: true, maxZoom: 22 }).setView(fallbackLocation, fallbackZoom);

/* ─── ビジュアルビューポート追従（iOS Safari ズーム・固定配置ズレ対策） ─── */
function _fitMapToVisualVP() {
  var mc = map.getContainer();
  var vv = window.visualViewport;
  if (vv) {
    mc.style.left   = vv.offsetLeft + 'px';
    mc.style.top    = vv.offsetTop  + 'px';
    mc.style.width  = vv.width      + 'px';
    mc.style.height = vv.height     + 'px';
  } else {
    mc.style.left   = '0';
    mc.style.top    = '0';
    mc.style.width  = window.innerWidth  + 'px';
    mc.style.height = window.innerHeight + 'px';
  }
  mc.style.right  = 'auto';
  mc.style.bottom = 'auto';
  map.invalidateSize({ animate: false });
}
(function() {
  _fitMapToVisualVP();
  var target = window.visualViewport || window;
  var events = window.visualViewport ? ['resize', 'scroll'] : ['resize'];
  events.forEach(function(ev) { target.addEventListener(ev, _fitMapToVisualVP); });
})();

/* ─── カスタムペイン ─── */
map.createPane('rinpanPane');
map.getPane('rinpanPane').style.zIndex = 405;    // 林班（民有林）
map.createPane('junrinpanPane');
map.getPane('junrinpanPane').style.zIndex = 408; // 準林班（林班・登記所備付地図の上、事務所界の下）
map.createPane('shinkoPane');
map.getPane('shinkoPane').style.zIndex = 410;    // 地方振興事務所界（林班の上）
map.createPane('rinrinPane');
map.getPane('rinrinPane').style.zIndex = 402;    // 全国森林資源メッシュ
map.createPane('tobizuPane');
map.getPane('tobizuPane').style.zIndex = 406;    // 登記所備付地図
map.createPane('kohanPane');
map.getPane('kohanPane').style.zIndex = 403;     // 森林計画図小班
map.createPane('gpxPane');
map.getPane('gpxPane').style.zIndex = 460;       // GPXトラック（最上層）

/* ─── ベースレイヤ（全て地図に追加、不要なものは opacity=0）─── */
const gsiStandard = L.tileLayer(
  "https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png",
  { attribution: gsiAttribution, maxNativeZoom: 18, maxZoom: 22, className: "grayscale-layer bm-multiply" }
);
const gsiAirPhoto = L.tileLayer(
  "https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg",
  { attribution: gsiAttribution, maxNativeZoom: 18, maxZoom: 22, className: "bm-multiply" }
);
const gsiRelief = L.tileLayer(
  "https://mygstrg.blob.core.windows.net/map/CSM/{z}/{x}/{y}.png",
  { attribution: '© 宮城県', maxNativeZoom: 17, maxZoom: 22, className: "bm-multiply", opacity: 0.7 }
);
gsiStandard.addTo(map);
gsiAirPhoto.addTo(map); gsiAirPhoto.setOpacity(0);
gsiRelief.addTo(map);   gsiRelief.setOpacity(0);

/* ─── ヘルパー関数 ─── */
function fmtDate(v) {
  if (!v) return '―';
  return String(v).replace('T00:00:00', '');
}

window.makeLayerPopup = function() { return null; };

function toast(msg, ms = 2000) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.style.display = 'block';
  clearTimeout(t._t);
  t._t = setTimeout(() => { t.style.display = 'none'; }, ms);
}

/* Excel連携レイヤレジストリ（excel.jsから参照）*/
window.pmLayers = {};

/* ─── 地方振興事務所界 ─── */
const SHINKO_OFFICES = ['大河原', '仙台', '北部', '東部', '気仙沼'];
const _shinkoStyle = { color: '#444', weight: 2, fillOpacity: 0.05, dashArray: '6 3', interactive: false };

const _shinkoLayers = {};
SHINKO_OFFICES.forEach(name => {
  // interactive:false で境界線を非クリック対象にする。
  // (これが true だと Leaflet の Path がクリックを map まで伝播させず、
  //  登記所備付地図クリック時のメッシュ集計が一切発火しなくなる)
  _shinkoLayers[name] = L.geoJSON(null, {
    pane: 'shinkoPane',
    style: () => _shinkoStyle,
    interactive: false
  });
});

fetch('data/地方振興事務所界.geojson')
  .then(r => r.json())
  .then(data => {
    data.features.forEach(feat => {
      const n = feat.properties['振興事務所'];
      if (_shinkoLayers[n]) _shinkoLayers[n].addData(feat);
    });
  });

/* ─── 林班レイヤ（民有林・PMTiles）─── */
const _rinpanLayers = {};  // office → protomapsL layer (作成済みキャッシュ)

/* 面の「視覚的中心」（極地点: 境界から最も遠い内側の点）を求める。
   protomaps-leaflet は面の最初の頂点（境界線上）にラベルを置くため自前で算出する */
function _polyLabelPoint(rings, precision) {
  precision = precision || 1;
  const area = r => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j].x - r[i].x) * (r[i].y + r[j].y); return a / 2; };
  let outer = null, oa = 0;
  for (const r of rings) { const a = area(r); if (Math.abs(a) > Math.abs(oa)) { oa = a; outer = r; } }
  if (!outer || outer.length < 3) return null;
  const rs = [outer].concat(rings.filter(r => r !== outer && r.length >= 3 && area(r) * oa < 0));
  // 点から全リングへの符号付き距離（内側が正）
  const dist = (x, y) => {
    let inside = false, min = Infinity;
    for (const r of rs) {
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const a = r[i], b = r[j];
        if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
        let px = a.x, py = a.y, dx = b.x - px, dy = b.y - py;
        if (dx !== 0 || dy !== 0) {
          const t = ((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy);
          if (t > 1) { px = b.x; py = b.y; } else if (t > 0) { px += dx * t; py += dy * t; }
        }
        const ddx = x - px, ddy = y - py, d2 = ddx * ddx + ddy * ddy;
        if (d2 < min) min = d2;
      }
    }
    return (inside ? 1 : -1) * Math.sqrt(min);
  };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of outer) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  const w = maxX - minX, h = maxY - minY, size = Math.min(w, h);
  if (size === 0) return { x: minX, y: minY };
  const mkCell = (x, y, hf) => { const d = dist(x, y); return { x, y, h: hf, d, max: d + hf * Math.SQRT2 }; };
  let best = mkCell(minX + w / 2, minY + h / 2, 0);
  const stack = [];
  const half = size / 2;
  for (let x = minX; x < maxX; x += size) for (let y = minY; y < maxY; y += size) stack.push(mkCell(x + half, y + half, half));
  stack.forEach(c => { if (c.d > best.d) best = c; });
  while (stack.length) {
    const c = stack.pop();
    if (c.d > best.d) best = c;
    if (c.max - best.d <= precision) continue;
    const hh = c.h / 2;
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) stack.push(mkCell(c.x + dx * hh, c.y + dy * hh, hh));
  }
  return { x: best.x, y: best.y };
}

/* 面の中心にラベルを置くシンボライザ（面以外は通常どおり） */
class _PolygonCenterTextSymbolizer {
  constructor(opts) { this.inner = new protomapsL.CenteredTextSymbolizer(opts); }
  place(e, t, n) {
    if (n.geomType === 3) {
      const c = _polyLabelPoint(t);
      if (!c) return;
      t = [[new t[0][0].constructor(c.x, c.y)]];
    }
    const labels = this.inner.place(e, t, n);
    if (labels && n.geomType === 3) {
      // タイル境界で分割された同一ポリゴンのラベル重複を防ぐ（属性が同じラベルが近接していれば1つだけ残す）
      const key = JSON.stringify(n.props);
      for (const l of labels) { l.deduplicationKey = key; l.deduplicationDistance = 256; }
    }
    return labels;
  }
}

/* ラベル共通スタイル（白縁取りで地図上でも読める） */
function _forestLabelRule(dataLayer, labelProps, color, minzoom, size) {
  return [{
    dataLayer, minzoom,
    symbolizer: new _PolygonCenterTextSymbolizer({
      labelProps,
      fill: color, stroke: '#ffffff', width: 3,
      font: `bold ${size}px sans-serif`
    })
  }];
}

function _getRinpanLayer(officeName, withLabel) {
  const key = `${officeName}_${withLabel ? 1 : 0}`;
  if (!_rinpanLayers[key]) {
    _rinpanLayers[key] = protomapsL.leafletLayer({
      url: `data/forest/rinpan/${officeName}.pmtiles`,
      maxDataZoom: 17,
      paintRules: [
        {
          dataLayer: 'rinpan',
          symbolizer: new protomapsL.PolygonSymbolizer({
            fill: 'rgba(100,200,100,0.2)',
            stroke: '#2d7a2d',
            width: 1
          })
        }
      ],
      labelRules: withLabel ? _forestLabelRule('rinpan', ['林班'], '#1b5e20', 12, 15) : [],
      pane: 'rinpanPane'
    });
  }
  return _rinpanLayers[key];
}

/* ─── 準林班レイヤ（林班と連動表示・PMTiles）─── */
const _junrinpanLayers = {};

/* 準林班ラベル: 林班コード＋準林班記号（例 D031ｲ）。タイルに連結項目が無いため描画時に組み立てる */
function _junrinpanLabelProps(z, f) {
  f.props.__label = `${f.props.RINPAN || ''}${f.props.JUNRINPAN || ''}`;
  return ['__label'];
}

function _getJunrinpanLayer(officeName, withLabel) {
  const key = `${officeName}_${withLabel ? 1 : 0}`;
  if (!_junrinpanLayers[key]) {
    _junrinpanLayers[key] = protomapsL.leafletLayer({
      url: `data/forest/junrinpan/${officeName}.pmtiles`,
      maxDataZoom: 17,
      paintRules: [
        {
          dataLayer: 'junrinpan',
          symbolizer: new protomapsL.PolygonSymbolizer({
            fill: 'rgba(0,0,0,0)',
            stroke: '#7e3fb5',
            width: 1
          })
        }
      ],
      labelRules: withLabel ? _forestLabelRule('junrinpan', _junrinpanLabelProps, '#5e2a96', 14, 12) : [],
      pane: 'junrinpanPane'
    });
  }
  return _junrinpanLayers[key];
}

let _kohanSel = null;
let _kohanShowRin = false;
let _kohanShowJun = false;
let _kohanShowShohan = false;
let _labelRin = false;
let _labelJun = false;
let _labelSho = false;

function _officeTargets(val) {
  return !val ? [] : val === 'all' ? SHINKO_OFFICES : [val];
}

function _syncJunrinpan() {
  Object.values(_junrinpanLayers).forEach(l => { if (map.hasLayer(l)) map.removeLayer(l); });
  _officeTargets(_kohanShowJun ? _kohanSel : null).forEach(name => _getJunrinpanLayer(name, _labelJun).addTo(map));
  _updateForestLegend();
}

/* ─── 森林計画図の凡例（表示中レイヤに合わせて内容が変わる）─── */
let _forestLegendOn = false;

function _updateForestLegend() {
  const el = document.getElementById('forestLegend');
  if (!el) return;
  const line = (color, label) =>
    `<div class="xl-leg-item"><span class="fl-line" style="border-top-color:${color}"></span>${label}</div>`;
  const box = (color, label, border) =>
    `<div class="xl-leg-item"><span class="xl-leg-sw" style="background:${color}${border ? `;border:1px solid ${border}` : ''}"></span>${label}</div>`;
  let html = '';
  if (_kohanShowRin && _kohanSel) html += line('#2d7a2d', '林班界');
  if (_kohanShowJun && _kohanSel) html += line('#7e3fb5', '準林班界');
  if (_kohanSel && _kohanShowShohan) {
    if (_kohanCurrentColorMode === '塗りなし') {
      html += line('#e63232', '小班界');
    } else {
      const isJyushu = _kohanCurrentColorMode === '中樹種';
      const colors = isJyushu ? KOHAN_JYUSHU_COLORS : KOHAN_RINSHU_COLORS;
      html += `<div class="xl-leg-title" style="margin-top:6px">小班（${isJyushu ? '中樹種' : '林種'}）</div>` +
        Object.entries(colors).map(([name, c]) => box(c, name || '不明')).join('');
    }
  }
  if (!_forestLegendOn || !html) { el.style.display = 'none'; return; }
  el.innerHTML = '<div class="xl-leg-title">森林計画図</div>' + html;
  el.style.display = 'block';
  _clampForestLegend();
}

/* 凡例はドラッグで移動可（位置は記憶、ダブルクリックで初期位置に戻す） */
const _FOREST_LEGEND_POS_KEY = 'forestLegendPos';

function _clampForestLegend() {
  const el = document.getElementById('forestLegend');
  if (!el || !el.style.left) return;
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(0, Math.min(r.left, innerWidth - r.width)) + 'px';
  el.style.top  = Math.max(0, Math.min(r.top,  innerHeight - r.height)) + 'px';
}

(function _initForestLegendDrag() {
  const el = document.getElementById('forestLegend');
  if (!el) return;
  el.title = 'ドラッグで移動／ダブルクリックで初期位置';
  try {
    const p = JSON.parse(localStorage.getItem(_FOREST_LEGEND_POS_KEY) || 'null');
    if (p && isFinite(p.left) && isFinite(p.top)) { el.style.left = p.left + 'px'; el.style.top = p.top + 'px'; }
  } catch (_) {}

  let dx = 0, dy = 0;
  el.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    const r = el.getBoundingClientRect();
    dx = e.clientX - r.left; dy = e.clientY - r.top;
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
  });
  el.addEventListener('pointermove', e => {
    if (!el.classList.contains('dragging')) return;
    el.style.left = Math.max(0, Math.min(e.clientX - dx, innerWidth - el.offsetWidth)) + 'px';
    el.style.top  = Math.max(0, Math.min(e.clientY - dy, innerHeight - el.offsetHeight)) + 'px';
  });
  const end = () => {
    if (!el.classList.contains('dragging')) return;
    el.classList.remove('dragging');
    try { localStorage.setItem(_FOREST_LEGEND_POS_KEY, JSON.stringify({ left: parseFloat(el.style.left), top: parseFloat(el.style.top) })); } catch (_) {}
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('dblclick', () => {
    el.style.left = ''; el.style.top = '';
    try { localStorage.removeItem(_FOREST_LEGEND_POS_KEY); } catch (_) {}
  });
  addEventListener('resize', _clampForestLegend);
})();


/* ─── 全国森林資源メッシュ（林野庁 PBF ベクトルタイル）─── */
const RINRIN_URL = 'https://miyagi-proxy.geoforest-001.workers.dev/rinya/{z}/{x}/{y}.pbf';
let _rinrinLayer = null;

const _RINRIN_COLORS = {
  'スギ':       '#FF4B00',
  'ヒノキ類':   '#4DC4FF',
  'マツ類':     '#89FAC2',
  'カラマツ':   '#005AFF',
  'トドマツ':   '#FF9933',
  'エゾマツ':   '#89FAC2',
  'ヒバ':       '#FFFF00',
  'その他針葉樹': '#000000',
  '広葉樹':     '#03AF7A',
  'タケ':       '#FFCABF',
  '針広混交林': '#BFBFBF',
  '新植地':     '#BFBFBF',
  '伐採跡地':   '#BFBFBF',
  'その他':     '#BFBFBF',
};

function _getRinrinLayer() {
  if (!_rinrinLayer) {
    _rinrinLayer = L.vectorGrid.protobuf(RINRIN_URL, {
      vectorTileLayerStyles: {
        '全国森林資源メッシュ': function(props) {
          const c = _RINRIN_COLORS[props['森林簿樹種1']] || '#888888';
          return { fill: true, fillColor: c, fillOpacity: 0.6, stroke: false, weight: 0 };
        }
      },
      pane: 'rinrinPane',
      minZoom: 13,
      maxNativeZoom: 16,
      maxZoom: 22,
      rendererFactory: L.canvas.tile,
      interactive: true,
    });
    _rinrinLayer.on('click', async function(e) {
      // 登記所備付地図の筆が選択中はメッシュ集計を優先する。
      // (vectorGridはクリックをmapまで伝播させないため、ここから直接呼ぶ)
      if (_currentTobizuKey) { await _tryParcelMeshCalc(e.latlng); return; }
      const props = e.layer.properties;
      if (!props) return;
      const rows = Object.entries(props)
        .filter(([, v]) => v !== null && v !== undefined && v !== '')
        .map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`)
        .join('');
      if (rows) L.popup().setLatLng(e.latlng).setContent(`<table class="forest-popup">${rows}</table>`).openOn(map);
    });
  }
  return _rinrinLayer;
}

function _showRinrinLegend() {
  const el = document.getElementById('rinrinLegend');
  if (!el) return;
  if (!el.dataset.built) {
    el.innerHTML = '<div class="xl-leg-title">樹種（森林資源メッシュ）</div>' +
      Object.entries(_RINRIN_COLORS).map(([name, color]) =>
        `<div class="xl-leg-item"><span class="xl-leg-sw" style="background:${color}"></span>${name}</div>`
      ).join('');
    el.dataset.built = '1';
  }
  el.style.display = 'block';
}

function _hideRinrinLegend() {
  const el = document.getElementById('rinrinLegend');
  if (el) el.style.display = 'none';
}

/* ─── 登記所備付地図（市区町村 PMTiles）─── */
const TOBIZU_DATA = {
  '大河原': ['七ヶ宿町','丸森町','大河原町','川崎町','村田町','柴田町','白石市','蔵王町','角田市'],
  '仙台':   ['七ヶ浜町','亘理町','仙台市太白区','仙台市宮城野区','仙台市泉区','仙台市若林区',
             '仙台市青葉区','利府町','名取市','塩竈市','多賀城市','大和町','大衡村','大郷町',
             '富谷市','山元町','岩沼市','松島町'],
  '北部':   ['加美町','大崎市_旧古川・松山・三本木','大崎市_旧鹿島台・岩出山・鳴子・田尻',
             '栗原市_栗駒・高清水・一迫・瀬峰・鶯沢','栗原市_築館・若柳','栗原市_金成・志波姫・花山',
             '涌谷町','美里町','色麻町'],
  '東部':   ['女川町','東松島市','登米市_豊里・米山・石越・南方・津山','登米市_迫・登米・東和・中田',
             '石巻市_旧石巻・河南・河北','石巻市_旧雄勝・桃生・北上・牡鹿'],
  '気仙沼': ['南三陸町','気仙沼市'],
};

// 振興事務所ごとのおおよその境界 [[minLat,minLon],[maxLat,maxLon]]
const SHINKO_BOUNDS = {
  '大河原': [[37.65, 140.35], [38.25, 140.95]],
  '仙台':   [[37.85, 140.65], [38.55, 141.15]],
  '北部':   [[38.45, 140.45], [38.95, 141.10]],
  '東部':   [[38.25, 141.10], [38.90, 141.60]],
  '気仙沼': [[38.65, 141.30], [39.00, 141.85]],
};

/* ─── 森林計画図（小班）PMTiles ─── */
const KOHAN_RINSHU_COLORS = {
  '人工林':   '#aaffcc',  // 薄い水色緑（公式：シアン斜線）
  '天然林':   '#55cc55',  // 中緑
  '竹林':     '#eeee00',  // 黄
  '伐採跡地': '#ffaa44',  // 橙茶
  '未立木地': '#eeeecc',  // 薄黄白
  '':         '#dddddd',
};
const KOHAN_JYUSHU_COLORS = {
  'スギ':    '#FF4B00',
  'ヒノキ類':'#4DC4FF',
  'マツ類':  '#89FAC2',
  'カラマツ':'#005AFF',
  'トドマツ':'#FF9933',
  'エゾマツ':'#89FAC2',
  'ナラ類':  '#03AF7A',
  'ブナ':    '#228B22',
  'クヌギ':  '#90EE90',
  'タケ':    '#c8d820',
  'その他L': '#BFBFBF',
  'その他N': '#8B6914',
  '':        '#cccccc',
};

const _kohanLayers = {};
let _kohanCurrentColorMode = '塗りなし';

function _getKohanPaintRules(colorMode) {
  if (colorMode === '塗りなし') {
    return [{
      dataLayer: 'kohan',
      symbolizer: new protomapsL.PolygonSymbolizer({ fill: 'rgba(0,0,0,0)', stroke: '#e63232', width: 0.5 })
    }];
  }
  const colors = colorMode === '中樹種' ? KOHAN_JYUSHU_COLORS : KOHAN_RINSHU_COLORS;
  const field = colorMode === '中樹種' ? '中樹種' : '林種';
  return [{
    dataLayer: 'kohan',
    symbolizer: new protomapsL.PolygonSymbolizer({
      fill: (z, f) => { const v = (f.props[field] || '').trim(); return colors[v] || '#cccccc'; },
      opacity: 0.65,
      stroke: '#e63232',
      width: 0.5
    })
  }];
}

function _getKohanLayer(officeName, colorMode, withLabel) {
  const key = `${officeName}_${colorMode}_${withLabel ? 1 : 0}`;
  if (!_kohanLayers[key]) {
    _kohanLayers[key] = protomapsL.leafletLayer({
      url: `data/forest/shohan/${officeName}.pmtiles`,
      maxDataZoom: 17,
      paintRules: _getKohanPaintRules(colorMode),
      labelRules: withLabel ? _forestLabelRule('kohan', ['小班'], '#b71c1c', 15, 11) : [],
      pane: 'kohanPane'
    });
  }
  return _kohanLayers[key];
}

function _applyKohan(officeName, colorMode) {
  Object.values(_rinpanLayers).forEach(l => { if (map.hasLayer(l)) map.removeLayer(l); });
  Object.values(_kohanLayers).forEach(l => { if (map.hasLayer(l)) map.removeLayer(l); });
  _kohanSel = officeName || null;
  _kohanCurrentColorMode = colorMode || '塗りなし';
  if (_kohanShowRin) {
    _officeTargets(officeName).forEach(name => _getRinpanLayer(name, _labelRin).addTo(map));
  }
  if (_kohanShowShohan) {
    _officeTargets(officeName).forEach(name => _getKohanLayer(name, _kohanCurrentColorMode, _labelSho).addTo(map));
  }
  _syncJunrinpan();
}

// PMTiles ヘッダー（先頭128バイト）から bbox を取得
async function _pmtilesBbox(url) {
  const res = await fetch(url, { headers: { Range: 'bytes=0-127' } });
  const buf = await res.arrayBuffer();
  const v = new DataView(buf);
  const minLon = v.getInt32(102, true) / 1e7;
  const minLat = v.getInt32(106, true) / 1e7;
  const maxLon = v.getInt32(110, true) / 1e7;
  const maxLat = v.getInt32(114, true) / 1e7;
  return [[minLat, minLon], [maxLat, maxLon]];
}

const _tobizuLayers = {};
let _currentTobizuKey = null;
let _tobizuCurrentOffice = null;

function _syncTobizuMuni(office, muniSelect) {
  _tobizuCurrentOffice = TOBIZU_DATA[office] ? office : null;
  muniSelect.innerHTML = '';
  const none = document.createElement('option'); none.value = ''; none.textContent = '(市区町村を選択)';
  muniSelect.appendChild(none);
  if (_tobizuCurrentOffice) {
    TOBIZU_DATA[_tobizuCurrentOffice].forEach(muni => {
      const opt = document.createElement('option'); opt.value = muni; opt.textContent = muni.replace(/_/g, ' ');
      muniSelect.appendChild(opt);
    });
    muniSelect.disabled = false;
    muniSelect.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } else {
    muniSelect.disabled = true;
  }
  _applyTobizu(null, null);
}

function _getTobizuLayer(office, muni) {
  const key = `${office}/${muni}`;
  if (!_tobizuLayers[key]) {
    _tobizuLayers[key] = protomapsL.leafletLayer({
      url: `data/touki/${office}/${muni}.pmtiles`,
      maxDataZoom: 17,
      paintRules: [
        {
          dataLayer: 'tobizu',
          symbolizer: new protomapsL.PolygonSymbolizer({
            fill: 'rgba(255,255,255,0.25)',
            stroke: '#000000',
            width: 1.0
          })
        }
      ],
      labelRules: [],
      pane: 'tobizuPane'
    });
  }
  return _tobizuLayers[key];
}

function _applyTobizu(office, muni) {
  if (_currentTobizuKey && _tobizuLayers[_currentTobizuKey]) {
    const prev = _tobizuLayers[_currentTobizuKey];
    if (map.hasLayer(prev)) map.removeLayer(prev);
  }
  _currentTobizuKey = null;
  delete window.pmLayers['登記所備付地図'];
  if (!office || !muni) return;
  _currentTobizuKey = `${office}/${muni}`;
  const layer = _getTobizuLayer(office, muni).addTo(map);
  // Excel連携の対象として登録（ポップアップは本ファイルの筆ポップアップ側で表示）
  window.pmLayers['登記所備付地図'] = {
    layer, dataLayer: 'tobizu', ownClick: true,
    keys: ['筆ID', 'ID', '地図名', '地番', '大字名', '小字名', '大字コード', '小字コード', '丁目名', '丁目コード']
  };
}

/* ─── 登記所備付地図 筆 × 全国森林資源メッシュ 集計 ─── */
const _tobizuPmSources = {};
let _meshCalcBusy = false;

function _tileLocalToLngLat(z, tx, ty, lx, ly, extent) {
  const n = Math.pow(2, z);
  const lng = (tx + lx / extent) / n * 360 - 180;
  const y = ty + ly / extent;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n)));
  return [lng, latRad * 180 / Math.PI];
}

// ポリゴンは GeoJSON 風の「リング配列」[ [ [lng,lat], ... ], ... ] で表現する
// (外周1本目 + 穴があれば以降) 。重いジオメトリライブラリ(Turf.js)は使わない。
function _mvtFeatureToRings(f, z, tx, ty, extent) {
  const rings = f.loadGeometry().map(ring => {
    const coords = ring.map(pt => _tileLocalToLngLat(z, tx, ty, pt.x, pt.y, extent));
    const first = coords[0], last = coords[coords.length - 1];
    if (!first || !last) return coords;
    if (first[0] !== last[0] || first[1] !== last[1]) coords.push(first);
    return coords;
  }).filter(r => r.length >= 4);
  return rings.length ? rings : null;
}

// レイキャスト法（偶奇則）による点内判定。rings[0]=外周、rings[1..]=穴
function _pointInRings(point, rings) {
  const inRing = (ring) => {
    const [x, y] = point;
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      const hit = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
      if (hit) inside = !inside;
    }
    return inside;
  };
  if (!inRing(rings[0])) return false;
  for (let i = 1; i < rings.length; i++) { if (inRing(rings[i])) return false; }
  return true;
}

function _ringsBbox(rings) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  rings.forEach(ring => ring.forEach(([x, y]) => {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }));
  return [minX, minY, maxX, maxY];
}

// 球面上のポリゴン面積(m²)。Chamberlain & Duquette の公式(turf/@mapbox/geojson-areaと同一)
const _EARTH_RADIUS_M = 6378137;
function _singleRingArea(ring) {
  const n = ring.length;
  if (n < 3) return 0;
  const toRad = d => d * Math.PI / 180;
  let area = 0;
  for (let i = 0; i < n; i++) {
    let lo, mid, hi;
    if (i === n - 2) { lo = n - 2; mid = n - 1; hi = 0; }
    else if (i === n - 1) { lo = n - 1; mid = 0; hi = 1; }
    else { lo = i; mid = i + 1; hi = i + 2; }
    const p1 = ring[lo], p2 = ring[mid], p3 = ring[hi];
    area += (toRad(p3[0]) - toRad(p1[0])) * Math.sin(toRad(p2[1]));
  }
  return area * _EARTH_RADIUS_M * _EARTH_RADIUS_M / 2;
}
function _ringsArea(rings) {
  if (!rings.length) return 0;
  let area = Math.abs(_singleRingArea(rings[0]));
  for (let i = 1; i < rings.length; i++) area -= Math.abs(_singleRingArea(rings[i]));
  return Math.abs(area);
}

// 指定座標を含む筆ポリゴンを登記所備付地図PMTilesから検索
async function _findTobizuParcelAt(pmUrl, lngLat) {
  const source = _tobizuPmSources[pmUrl] || (_tobizuPmSources[pmUrl] = new protomapsL.PmtilesSource(pmUrl, true));
  const ll = L.latLng(lngLat[1], lngLat[0]);
  for (let z = 17; z >= 12; z--) {
    const p = map.project(ll, z).divideBy(256).floor();
    let tileResp;
    try { tileResp = await source.p.getZxy(z, p.x, p.y); } catch (_) { continue; }
    if (!tileResp) continue;
    const vt = new VectorTile(new Pbf(new Uint8Array(tileResp.data)));
    const layerNames = Object.keys(vt.layers);
    if (!layerNames.length) return null;
    const layer = vt.layers[layerNames[0]];
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      const rings = _mvtFeatureToRings(f, z, p.x, p.y, layer.extent);
      if (rings && _pointInRings(lngLat, rings)) {
        return { properties: f.properties, polygon: rings };
      }
    }
    return null; // タイルは存在するが該当筆なし = データ範囲外
  }
  return null;
}

// 筆ポリゴンと重なる森林資源メッシュのセルを集計(セル中心点が筆内にあるかで判定)
async function _summarizeMeshForPolygon(polygon) {
  const bbox = _ringsBbox(polygon); // [minLng, minLat, maxLng, maxLat]
  const z = 14;
  const nw = map.project(L.latLng(bbox[3], bbox[0]), z).divideBy(256);
  const se = map.project(L.latLng(bbox[1], bbox[2]), z).divideBy(256);
  const minTx = Math.floor(nw.x), maxTx = Math.floor(se.x);
  const minTy = Math.floor(nw.y), maxTy = Math.floor(se.y);
  const bySpecies = {};
  let matchedArea = 0;

  for (let tx = minTx; tx <= maxTx; tx++) {
    for (let ty = minTy; ty <= maxTy; ty++) {
      let buf;
      try {
        const res = await fetch(RINRIN_URL.replace('{z}', z).replace('{x}', tx).replace('{y}', ty));
        if (!res.ok) continue;
        buf = await res.arrayBuffer();
      } catch (_) { continue; }
      const vt = new VectorTile(new Pbf(new Uint8Array(buf)));
      const layer = vt.layers['全国森林資源メッシュ'];
      if (!layer) continue;
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        const ring = f.loadGeometry()[0];
        if (!ring || !ring.length) continue;
        let cx = 0, cy = 0;
        ring.forEach(pt => { cx += pt.x; cy += pt.y; });
        cx /= ring.length; cy /= ring.length;
        const centroid = _tileLocalToLngLat(z, tx, ty, cx, cy, layer.extent);
        if (centroid[0] < bbox[0] || centroid[0] > bbox[2] || centroid[1] < bbox[1] || centroid[1] > bbox[3]) continue;
        if (!_pointInRings(centroid, polygon)) continue;
        const cellRings = _mvtFeatureToRings(f, z, tx, ty, layer.extent);
        if (!cellRings) continue;
        const area = _ringsArea(cellRings);
        const species = f.properties['森林簿樹種1'] || 'その他';
        const age = parseFloat(f.properties['林齢']) || 0;
        if (!bySpecies[species]) bySpecies[species] = { areaM2: 0, ageWeighted: 0 };
        bySpecies[species].areaM2 += area;
        bySpecies[species].ageWeighted += age * area;
        matchedArea += area;
      }
    }
  }
  return { matchedArea, bySpecies };
}

function _buildParcelMeshPopupHtml(props, polygon, agg) {
  const title = [props['大字名'], props['小字名'], props['地番']].filter(Boolean).join(' ');
  const parcelArea = _ringsArea(polygon);
  const rows = Object.entries(agg.bySpecies)
    .sort((a, b) => b[1].areaM2 - a[1].areaM2)
    .map(([species, d]) => {
      const pct = agg.matchedArea > 0 ? (d.areaM2 / agg.matchedArea * 100) : 0;
      const avgAge = d.areaM2 > 0 ? Math.round(d.ageWeighted / d.areaM2) : 0;
      const color = _RINRIN_COLORS[species] || '#888';
      return `<tr>
        <th><span class="xl-leg-sw" style="background:${color};margin-right:4px"></span>${species}</th>
        <td>${Math.round(d.areaM2).toLocaleString()} ㎡</td>
        <td>${pct.toFixed(1)}%</td>
        <td>${avgAge}年</td>
      </tr>`;
    }).join('');
  return `<div class="forest-popup">
    <div class="popup-title">📐 ${title || '選択区画'}</div>
    <table class="mesh-summary-table">
      <tr><th>樹種</th><th>面積</th><th>割合</th><th>平均林齢</th></tr>
      ${rows || '<tr><td colspan="4" style="color:#999">メッシュデータなし</td></tr>'}
    </table>
    <div style="font-size:10px;color:#888;margin-top:5px;padding-top:4px;border-top:1px solid #eee;">
      登記地積 約${Math.round(parcelArea).toLocaleString()} ㎡ ／ メッシュ集計面積 約${Math.round(agg.matchedArea).toLocaleString()} ㎡<br>
      ※メッシュ中心点が区画内にあるセルを集計（簡易判定のため実面積と差が出ます）
    </div>
    ${window.xlsxExtraHtml ? window.xlsxExtraHtml('登記所備付地図', props) : ''}
  </div>`;
}

function _buildParcelOnlyPopupHtml(props) {
  const title = [props['大字名'], props['小字名'], props['地番']].filter(Boolean).join(' ');
  return `<div class="forest-popup">
    <div class="popup-title">📐 ${title || '選択区画'}</div>
    <div style="font-size:11px;color:#888;">
      「全国森林資源メッシュ」を表示すると樹種の集計も表示されます
    </div>
    ${window.xlsxExtraHtml ? window.xlsxExtraHtml('登記所備付地図', props) : ''}
  </div>`;
}

async function _tryParcelMeshCalc(latlng) {
  if (!_currentTobizuKey || _meshCalcBusy) return false;
  _meshCalcBusy = true;
  toast('区画を検索中…', 2000);
  try {
    const pmUrl = `data/touki/${_currentTobizuKey}.pmtiles`;
    const parcel = await _findTobizuParcelAt(pmUrl, [latlng.lng, latlng.lat]);
    if (!parcel) { toast('この地点に区画データがありません', 2000); return true; }

    const meshVisible = !!(_rinrinLayer && map.hasLayer(_rinrinLayer));
    if (!meshVisible) {
      L.popup().setLatLng(latlng).setContent(_buildParcelOnlyPopupHtml(parcel.properties)).openOn(map);
      return true;
    }

    toast('メッシュ集計中…', 2500);
    const agg = await _summarizeMeshForPolygon(parcel.polygon);
    const html = _buildParcelMeshPopupHtml(parcel.properties, parcel.polygon, agg);
    L.popup().setLatLng(latlng).setContent(html).openOn(map);
    return true;
  } catch (err) {
    console.error(err);
    toast('集計に失敗しました', 2500);
    return true;
  } finally {
    _meshCalcBusy = false;
  }
}

map.on('click', function(e) { _tryParcelMeshCalc(e.latlng); });

// 全国森林資源メッシュ(vectorGrid)のキャンバスタイルは、フィーチャーに
// 当たったか否かに関わらずクリックの map への伝播を止めてしまう。
// バブリングフェーズを待たず、キャプチャフェーズで直接拾うことで回避する。
map.getPane('rinrinPane').addEventListener('click', function(domEvent) {
  if (!_currentTobizuKey || _meshCalcBusy) return;
  const latlng = map.mouseEventToLatLng(domEvent);
  _tryParcelMeshCalc(latlng);
}, true);

/* ─── レイヤ初期化 ─── */
window.overlays = {};
const el = document.getElementById('loadingIndicator');
if (el) { el.classList.add('hidden'); setTimeout(() => el.remove(), 400); }
renderLayerControl();

/* ─── レイヤコントロール ─── */
function renderLayerControl() {
  const mkLegend = (items) => {
    const rows = items.map(([color, label, type]) => {
      const cls  = type === 'line' ? 'lgnd-line' : 'lgnd-poly';
      const style = type === 'line'
        ? `background:${color}`
        : `background:${color};border:1px solid rgba(0,0,0,0.3)`;
      return `<span class="lgnd-row"><span class="lgnd-swatch ${cls}" style="${style}"></span>${label}</span>`;
    }).join('');
    return `<span class="layer-legend">${rows}</span>`;
  };

  // L.control.layers は使わず独自パネル（Leafletのcollapse干渉を完全回避）
  const panel = document.createElement('div');
  panel.className = 'leaflet-control-layers leaflet-control';
  document.body.appendChild(panel);
  const lcList = document.createElement('div');
  lcList.className = 'leaflet-control-layers-list';
  panel.appendChild(lcList);
  const overlaysDiv = document.createElement('div');
  overlaysDiv.className = 'leaflet-control-layers-overlays';
  lcList.appendChild(overlaysDiv);

  /* ── メニュー常時表示トグルボタン（body直下・fixed）── */
  const toggleBtn = document.createElement('button');
  toggleBtn.className = 'lc-open-btn'; toggleBtn.textContent = '☰ メニュー';
  document.body.appendChild(toggleBtn);

  let _updatePanelBottomClear = () => {};
  function openPanel()  { panel.classList.remove('lc-hidden'); toggleBtn.textContent = '✕ 閉じる'; document.body.classList.add('panel-open'); _updatePanelBottomClear(); }
  function closePanel() { panel.classList.add('lc-hidden');    toggleBtn.textContent = '☰ メニュー'; document.body.classList.remove('panel-open'); }
  toggleBtn.addEventListener('click', function() {
    if (panel.classList.contains('lc-hidden')) openPanel(); else closePanel();
  });
  document.body.classList.toggle('panel-open', !panel.classList.contains('lc-hidden'));

  /* パネルが右下のボタン群（ログ開始など）に重ならないよう、その高さ分を避ける */
  const _brCorner = document.querySelector('.leaflet-bottom.leaflet-right');
  if (_brCorner) {
    _updatePanelBottomClear = () => {
      const h = innerHeight - _brCorner.getBoundingClientRect().top;
      document.documentElement.style.setProperty('--panel-bottom-clear', Math.max(0, Math.round(h)) + 'px');
    };
    _updatePanelBottomClear();
    new MutationObserver(_updatePanelBottomClear).observe(_brCorner, { childList: true, subtree: true, characterData: true });
    if (window.ResizeObserver) new ResizeObserver(_updatePanelBottomClear).observe(_brCorner);
    addEventListener('resize', _updatePanelBottomClear);
  }

  /* ── ツールボックス ── */
  const tbDiv = document.createElement('div'); tbDiv.id = 'tbLayers';

  const curBtn = document.createElement('button');
  curBtn.className = 'tb-btn'; curBtn.id = 'btnCurrentLoc';
  curBtn.innerHTML = '<span class="ico">📍</span><span>現在地</span>';
  curBtn.addEventListener('click', function() {
    const btn = this;
    if (_follow) {
      _follow = false;
      btn.classList.remove('active');
      toast('現在地の追従を解除しました', 1500);
      return;
    }
    if (!navigator.geolocation) {
      toast('この端末では現在地を取得できません', 3000); return;
    }
    _follow = true;
    btn.classList.add('active');
    if (_gpsInitDone && _lastKnownPos) {
      const latlng = [_lastKnownPos.coords.latitude, _lastKnownPos.coords.longitude];
      _lastProgrammaticPan = Date.now();
      map.setView(latlng, Math.max(map.getZoom(), currentLocationZoom), { animate: true });
      return;
    }
    btn.classList.add('loading');
    _startGPS();
  });

  const xlsxBtn = document.createElement('button');
  xlsxBtn.className = 'tb-btn'; xlsxBtn.id = 'btnExcelLink';
  xlsxBtn.innerHTML = '<span class="ico">📊</span><span>Excel連携</span>';
  xlsxBtn.addEventListener('click', () => { if (window.xlsxOpenFile) window.xlsxOpenFile(); });

  tbDiv.appendChild(curBtn);
  lcList.insertBefore(tbDiv, lcList.firstChild);

  const xlsxWrap = document.createElement('div');
  xlsxWrap.style.padding = '2px 0 4px';
  xlsxWrap.appendChild(xlsxBtn);
  overlaysDiv.appendChild(xlsxWrap);

  /* ── ベースマップ セクション ── */
  const bmSep = document.createElement('div'); bmSep.className = 'leaflet-control-layers-separator';
  const bmLbl = document.createElement('div'); bmLbl.className = 'lc-section-label'; bmLbl.textContent = 'ベースマップ';
  lcList.insertBefore(bmSep, tbDiv.nextSibling);
  lcList.insertBefore(bmLbl, bmSep.nextSibling);

  const bmContainer = document.createElement('div');
  [
    { id: 'bmStd', label: '地理院標準地図', layer: gsiStandard, defVal: 1.0 },
    { id: 'bmAir', label: '航空写真',       layer: gsiAirPhoto, defVal: 0.0 },
    { id: 'bmRlf', label: 'CS立体図',       layer: gsiRelief,   defVal: 0.0 },
  ].forEach(def => {
    const item   = document.createElement('div'); item.className = 'bm-item';
    const row    = document.createElement('div'); row.className  = 'bm-row';
    const chk    = document.createElement('input'); chk.type = 'checkbox'; chk.id = def.id; chk.checked = def.defVal > 0;
    const lbl    = document.createElement('label'); lbl.setAttribute('for', def.id); lbl.textContent = def.label;
    const pct    = document.createElement('span'); pct.className = 'bm-pct'; pct.id = def.id + 'Pct'; pct.textContent = Math.round(def.defVal * 100) + '%';
    const slider = document.createElement('input'); slider.type = 'range'; slider.className = 'bm-slider';
    slider.min = 0; slider.max = 1; slider.step = 0.05; slider.value = def.defVal;
    if (def.defVal === 0) { slider.disabled = true; slider.style.opacity = '0.4'; }
    row.append(chk, lbl, pct); item.append(row, slider); bmContainer.appendChild(item);

    function applyBm(val) {
      def.layer.setOpacity(val);
      pct.textContent = Math.round(val * 100) + '%';
      chk.checked = val > 0; slider.value = val;
      slider.disabled = val === 0; slider.style.opacity = val === 0 ? '0.4' : '1';
    }
    chk.addEventListener('change', function() { applyBm(this.checked ? (parseFloat(slider.value) || 1.0) : 0); });
    slider.addEventListener('input', function() { applyBm(parseFloat(this.value)); });
  });
  lcList.insertBefore(bmContainer, bmLbl.nextSibling);

  /* ── 地方振興事務所 セレクト ── */
  const ovLbl = document.createElement('div'); ovLbl.className = 'lc-section-label'; ovLbl.textContent = '地方振興事務所';
  overlaysDiv.insertBefore(ovLbl, overlaysDiv.firstChild);

  const shinkoSelect = document.createElement('select');
  shinkoSelect.className = 'shinko-select';
  L.DomEvent.disableScrollPropagation(shinkoSelect);
  [
    { value: '',    label: '(表示しない)' },
    { value: 'all', label: '全て表示'     },
    ...SHINKO_OFFICES.map(n => ({ value: n, label: n }))
  ].forEach(({ value, label }) => {
    const opt = document.createElement('option');
    opt.value = value; opt.textContent = label;
    shinkoSelect.appendChild(opt);
  });
  shinkoSelect.addEventListener('change', function() {
    const val = this.value;
    SHINKO_OFFICES.forEach(name => {
      if (map.hasLayer(_shinkoLayers[name])) map.removeLayer(_shinkoLayers[name]);
      if (val === 'all' || val === name) _shinkoLayers[name].addTo(map);
    });
    _syncTobizuMuni(val, tobizuMuniSelect);
    _applyKohan(val || null, kohanColorSelect.value);
    if (SHINKO_BOUNDS[val]) {
      map.flyToBounds(SHINKO_BOUNDS[val], { padding: [30, 30], maxZoom: 12 });
    }
  });
  const shinkoSelectWrap = document.createElement('div');
  shinkoSelectWrap.className = 'shinko-select-wrap';
  shinkoSelectWrap.appendChild(shinkoSelect);
  overlaysDiv.insertBefore(shinkoSelectWrap, ovLbl.nextSibling);

  /* ── 登記所備付地図 セクション ── */
  const tobizuSep = document.createElement('div'); tobizuSep.className = 'leaflet-control-layers-separator';
  const tobizuLbl = document.createElement('div'); tobizuLbl.className = 'lc-section-label'; tobizuLbl.textContent = '登記所備付地図';
  overlaysDiv.insertBefore(tobizuSep, xlsxWrap);
  overlaysDiv.insertBefore(tobizuLbl, xlsxWrap);

  const tobizuMuniSelect = document.createElement('select'); tobizuMuniSelect.className = 'shinko-select'; tobizuMuniSelect.disabled = true;
  L.DomEvent.disableScrollPropagation(tobizuMuniSelect);
  const _tobizuMuniNone = document.createElement('option'); _tobizuMuniNone.value = ''; _tobizuMuniNone.textContent = '(市区町村を選択)';
  tobizuMuniSelect.appendChild(_tobizuMuniNone);
  const tobizuMuniWrap = document.createElement('div'); tobizuMuniWrap.className = 'shinko-select-wrap';
  tobizuMuniWrap.appendChild(tobizuMuniSelect);
  overlaysDiv.insertBefore(tobizuMuniWrap, xlsxWrap);

  tobizuMuniSelect.addEventListener('change', async function() {
    const muni = this.value;
    _applyTobizu(_tobizuCurrentOffice || null, muni || null);
    if (_tobizuCurrentOffice && muni) {
      try {
        const bbox = await _pmtilesBbox(`data/touki/${_tobizuCurrentOffice}/${muni}.pmtiles`);
        map.flyToBounds(bbox, { padding: [30, 30] });
      } catch (_) {}
    }
  });

  /* ── 森林計画図（小班）セクション ── */
  const kohanSep = document.createElement('div'); kohanSep.className = 'leaflet-control-layers-separator';
  const kohanLbl = document.createElement('div'); kohanLbl.className = 'lc-section-label'; kohanLbl.textContent = '森林計画図（林班・準林班・小班）';
  overlaysDiv.insertBefore(kohanSep, xlsxWrap);
  overlaysDiv.insertBefore(kohanLbl, xlsxWrap);

  const kohanChkRow = document.createElement('div'); kohanChkRow.className = 'rinrin-row';
  const _mkKohanChk = (id, text) => {
    const chk = document.createElement('input'); chk.type = 'checkbox'; chk.id = id; chk.checked = false;
    const lbl = document.createElement('label'); lbl.setAttribute('for', id); lbl.textContent = text;
    kohanChkRow.append(chk, lbl);
    return chk;
  };
  kohanChkRow.style.flexWrap = 'wrap';
  const kohanRinChk = _mkKohanChk('kohanRinChk', '林班');
  const kohanJunChk = _mkKohanChk('kohanJunChk', '準林班');
  const kohanShoChk = _mkKohanChk('kohanShoChk', '小班');
  L.DomEvent.disableScrollPropagation(kohanChkRow);
  overlaysDiv.insertBefore(kohanChkRow, xlsxWrap);

  const kohanColorSelect = document.createElement('select'); kohanColorSelect.className = 'shinko-select';
  L.DomEvent.disableScrollPropagation(kohanColorSelect);
  [{ value: '塗りなし', label: '塗りなし（境界線のみ）' }, { value: '林種', label: '色分け: 林種' }, { value: '中樹種', label: '色分け: 中樹種' }].forEach(({ value, label }) => {
    const opt = document.createElement('option'); opt.value = value; opt.textContent = label;
    kohanColorSelect.appendChild(opt);
  });
  kohanColorSelect.disabled = true;

  const kohanLabelRow = document.createElement('div'); kohanLabelRow.className = 'rinrin-row';
  kohanLabelRow.style.flexWrap = 'wrap';
  const kohanLabelCap = document.createElement('span'); kohanLabelCap.textContent = 'ラベル:';
  kohanLabelCap.style.cssText = 'font-size:13px;color:#1e4d2b';
  kohanLabelRow.appendChild(kohanLabelCap);
  const _mkLabelChk = (id, text) => {
    const chk = document.createElement('input'); chk.type = 'checkbox'; chk.id = id;
    const lbl = document.createElement('label'); lbl.setAttribute('for', id); lbl.textContent = text;
    kohanLabelRow.append(chk, lbl);
    return chk;
  };
  const kohanLabelRin = _mkLabelChk('kohanLabelRin', '林班');
  const kohanLabelJun = _mkLabelChk('kohanLabelJun', '準林班');
  const kohanLabelSho = _mkLabelChk('kohanLabelSho', '小班');
  L.DomEvent.disableScrollPropagation(kohanLabelRow);
  overlaysDiv.insertBefore(kohanLabelRow, xlsxWrap);
  function _onKohanLabelChk() {
    _labelRin = kohanLabelRin.checked;
    _labelJun = kohanLabelJun.checked;
    _labelSho = kohanLabelSho.checked;
    _applyKohan(shinkoSelect.value || null, kohanColorSelect.value);
  }
  kohanLabelRin.addEventListener('change', _onKohanLabelChk);
  kohanLabelJun.addEventListener('change', _onKohanLabelChk);
  kohanLabelSho.addEventListener('change', _onKohanLabelChk);

  const kohanColorWrap = document.createElement('div'); kohanColorWrap.className = 'shinko-select-wrap';
  kohanColorWrap.appendChild(kohanColorSelect);
  overlaysDiv.insertBefore(kohanColorWrap, xlsxWrap);

  kohanColorSelect.addEventListener('change', function() {
    if (shinkoSelect.value) _applyKohan(shinkoSelect.value, this.value);
  });
  const kohanLegendRow = document.createElement('div'); kohanLegendRow.className = 'rinrin-row';
  const kohanLegendChk = document.createElement('input'); kohanLegendChk.type = 'checkbox'; kohanLegendChk.id = 'forestLegendChk'; kohanLegendChk.checked = _forestLegendOn;
  const kohanLegendLbl = document.createElement('label'); kohanLegendLbl.setAttribute('for', 'forestLegendChk'); kohanLegendLbl.textContent = '凡例を表示';
  kohanLegendRow.append(kohanLegendChk, kohanLegendLbl);
  L.DomEvent.disableScrollPropagation(kohanLegendRow);
  overlaysDiv.insertBefore(kohanLegendRow, xlsxWrap);
  kohanLegendChk.addEventListener('change', function() { _forestLegendOn = this.checked; _updateForestLegend(); });

  function _onKohanChk() {
    _kohanShowRin = kohanRinChk.checked;
    _kohanShowJun = kohanJunChk.checked;
    _kohanShowShohan = kohanShoChk.checked;
    kohanColorSelect.disabled = !_kohanShowShohan;
    _applyKohan(shinkoSelect.value || null, kohanColorSelect.value);
    if (!shinkoSelect.value && (_kohanShowRin || _kohanShowJun || _kohanShowShohan)) {
      toast('地方振興事務所を選択してください', 2500);
    }
  }
  kohanRinChk.addEventListener('change', _onKohanChk);
  kohanJunChk.addEventListener('change', _onKohanChk);
  kohanShoChk.addEventListener('change', _onKohanChk);

  /* 森林計画図セクションを登記所備付地図の上に配置 */
  [kohanSep, kohanLbl, kohanChkRow, kohanColorWrap, kohanLabelRow, kohanLegendRow].forEach(el => overlaysDiv.insertBefore(el, tobizuSep));

  /* ── 全国森林資源メッシュ セクション ── */
  const rinrinSep = document.createElement('div'); rinrinSep.className = 'leaflet-control-layers-separator';
  const rinrinLbl = document.createElement('div'); rinrinLbl.className = 'lc-section-label'; rinrinLbl.textContent = '全国森林資源メッシュ（林野庁）';
  overlaysDiv.appendChild(rinrinSep);
  overlaysDiv.appendChild(rinrinLbl);

  const rinrinWrap = document.createElement('div'); rinrinWrap.className = 'rinrin-row';
  const rinrinChk = document.createElement('input'); rinrinChk.type = 'checkbox'; rinrinChk.id = 'rinrinChk';
  const rinrinChkLbl = document.createElement('label'); rinrinChkLbl.setAttribute('for', 'rinrinChk'); rinrinChkLbl.textContent = '表示する';
  rinrinWrap.append(rinrinChk, rinrinChkLbl);
  overlaysDiv.appendChild(rinrinWrap);
  L.DomEvent.disableScrollPropagation(rinrinWrap);

  rinrinChk.addEventListener('change', function() {
    const layer = _getRinrinLayer();
    if (this.checked) { layer.addTo(map); _showRinrinLegend(); }
    else { if (map.hasLayer(layer)) map.removeLayer(layer); _hideRinrinLegend(); }
  });

  /* ── ZIPレイヤ セクション（初期は非表示） ── */
  const zipSep  = document.createElement('div'); zipSep.className = 'leaflet-control-layers-separator';
  const zipLbl  = document.createElement('div'); zipLbl.className = 'lc-section-label'; zipLbl.textContent = 'ZIPレイヤ';
  const zipList = document.createElement('div'); zipList.id = 'zipLayerList';
  [zipSep, zipLbl, zipList].forEach(el => { el.style.display = 'none'; overlaysDiv.appendChild(el); });
  window._zipUi = { sep: zipSep, lbl: zipLbl, list: zipList };

}

/* ─── GeoTIFF読込 ─── */
let _geotiffLayer = null;
let _geotiffPaneName = null;
let _geotiffSeq = 0;

function _nukeGeotiffLayers() {
  /* 旧ペインを即座に非表示にして3秒後に削除（GPU残像対策） */
  if (_geotiffPaneName) {
    const old = map.getPane(_geotiffPaneName);
    if (old) {
      old.style.display = 'none';
      const snap = old;
      setTimeout(() => { try { snap.remove(); } catch (_) {} }, 3000);
    }
    _geotiffPaneName = null;
  }
  /* 旧レイヤーをマップから除去 */
  if (_geotiffLayer) {
    try { map.removeLayer(_geotiffLayer); } catch (_) {}
    _geotiffLayer = null;
  }
}

/* GeoRasterLayer が proj4 を使えるよう EPSG 定義を登録 */
async function _ensureProj4ForGeotiff(epsgCode) {
  if (!epsgCode || epsgCode === 4326) return true;
  if (!window.proj4) {
    await _loadScript('https://unpkg.com/proj4@2.9.0/dist/proj4.js');
  }
  const key = `EPSG:${epsgCode}`;
  if (proj4.defs(key)) return true;
  const zone = _JP_PLANE[epsgCode];
  if (!zone) return false;
  const [lon0, lat0] = zone;
  proj4.defs(key, `+proj=tmerc +lat_0=${lat0} +lon_0=${lon0} +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs`);
  return true;
}

async function _loadGeoTIFF(file) {
  if (!file) return;
  const seq = ++_geotiffSeq;
  _nukeGeotiffLayers();
  _showGeotiffCard('\u{1F504} 読み込み中...');
  try {
    const buf = await file.arrayBuffer();
    if (seq !== _geotiffSeq) return;
    const georaster = await parseGeoraster(buf);
    if (seq !== _geotiffSeq) return;
    /* 投影座標系の場合 proj4 に定義を登録（georaster-layer-for-leaflet が自動変換） */
    const epsg = georaster.projection;
    if (epsg && epsg !== 4326) {
      const ok = await _ensureProj4ForGeotiff(epsg);
      if (!ok) {
        const card = document.getElementById('geotiffCard');
        if (card) card.remove();
        toast(`EPSG:${epsg} は未対応の座標系です。QGISでEPSG:4326に変換してください。`, 5000);
        return;
      }
    }
    /* 毎回ユニークなペイン名を生成（旧ペインとの混在を完全排除） */
    const paneName = `gtPane_${seq}`;
    map.createPane(paneName).style.zIndex = '250';
    _geotiffPaneName = paneName;
    _geotiffLayer = new GeoRasterLayer({ georaster, opacity: 0.75, resolution: 256, pane: paneName });
    _geotiffLayer.addTo(map);
    map.fitBounds(_geotiffLayer.getBounds());
    _showGeotiffCard(file.name);
    toast('GeoTIFF読み込み完了', 2000);
  } catch (err) {
    if (seq !== _geotiffSeq) return;
    const card = document.getElementById('geotiffCard');
    if (card) card.remove();
    toast('GeoTIFFの読み込みに失敗しました', 2500);
    console.error(err);
  }
}

function _showGeotiffCard(name) {
  let card = document.getElementById('geotiffCard');
  if (!card) {
    card = document.createElement('div');
    card.id = 'geotiffCard';
    document.body.appendChild(card);
  }
  clearTimeout(card._miniTimer);

  const short = name.length > 24 ? name.slice(0, 21) + '...' : name;

  const doRemove = () => {
    _nukeGeotiffLayers();
    card.remove();
  };

  const showFull = () => {
    clearTimeout(card._miniTimer);
    card.classList.remove('geotiff-card-mini');
    card.onclick = null;
    card.innerHTML = `<span>🗺 ${short}</span><button id="geotiffCardClose">✕ 解除</button>`;
    document.getElementById('geotiffCardClose').onclick = doRemove;
    card._miniTimer = setTimeout(() => {
      card.classList.add('geotiff-card-mini');
      card.textContent = '🗺';
      card.onclick = showFull;
    }, 5000);
  };

  showFull();
}

/* ─── GeoJSON / GeoPackage 読込 ─── */
let _vectorDropLayer = null;

function _loadScript(url) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url; s.onload = resolve; s.onerror = reject;
    document.head.appendChild(s);
  });
}

function _renderVectorLayer(geojson, filename) {
  if (_vectorDropLayer) { map.removeLayer(_vectorDropLayer); }
  _vectorDropLayer = L.geoJSON(geojson, {
    style: { color: '#9c27b0', weight: 2, fillOpacity: 0.15, opacity: 0.9 },
    pointToLayer: (f, ll) => L.circleMarker(ll, { radius: 5, color: '#9c27b0', fillOpacity: 0.8 }),
    onEachFeature: (f, layer) => {
      if (!f.properties) return;
      const rows = Object.entries(f.properties)
        .filter(([, v]) => v !== null && v !== undefined)
        .map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('');
      if (rows) layer.bindPopup(`<table class="forest-popup">${rows}</table>`);
    }
  }).addTo(map);
  const bounds = _vectorDropLayer.getBounds();
  if (bounds.isValid()) map.fitBounds(bounds, { padding: [40, 40] });
  _showVectorCard(filename);
}

function _showVectorCard(name) {
  let card = document.getElementById('vectorDropCard');
  if (!card) {
    card = document.createElement('div');
    card.id = 'vectorDropCard';
    document.body.appendChild(card);
  }
  const short = name.length > 24 ? name.slice(0, 21) + '...' : name;
  card.innerHTML = `<span>📋 ${short}</span><button id="vectorDropClose">✕ 解除</button>`;
  document.getElementById('vectorDropClose').onclick = () => {
    if (_vectorDropLayer) { map.removeLayer(_vectorDropLayer); _vectorDropLayer = null; }
    card.remove();
  };
}

async function _loadGeoJSON(file) {
  if (!file) return;
  try {
    const raw = JSON.parse(await file.text());
    /* FeatureCollection に正規化 */
    let fc = raw.type === 'FeatureCollection' ? raw
           : raw.type === 'Feature' ? { type: 'FeatureCollection', features: [raw] }
           : { type: 'FeatureCollection', features: [] };

    /* crs プロパティから EPSG コードを取得 */
    let epsgId = null;
    const crsName = raw.crs?.properties?.name || '';
    const m = crsName.match(/EPSG[::]+(\d+)/i);
    if (m) epsgId = parseInt(m[1]);

    /* 座標が地理座標系の範囲外なら再投影 */
    if (fc.features.length > 0) {
      let tc = fc.features[0].geometry?.coordinates;
      if (tc) {
        while (Array.isArray(tc[0])) tc = tc[0];
        if (Math.abs(tc[0]) > 180 || Math.abs(tc[1]) > 90) {
          toast('座標系を判定中...', 5000);
          const result = await _resolveJpPlaneTransform(tc, epsgId);
          if (!result) {
            toast('⚠ 座標系を判別できません。WGS84 に変換してから読み込んでください。', 6000);
            return;
          }
          fc.features = fc.features.map(f =>
            f.geometry ? { ...f, geometry: _applyCoordTransform(f.geometry, result.fn) } : f
          );
          toast(`GeoJSON読み込み完了（${fc.features.length}件, EPSG:${result.epsgId}→WGS84）`, 2500);
          _renderVectorLayer(fc, file.name);
          return;
        }
      }
    }
    _renderVectorLayer(fc, file.name);
    toast(`GeoJSON読み込み完了（${fc.features.length}件）`, 2000);
  } catch (e) {
    toast('GeoJSONの読み込みに失敗しました', 2500);
    console.error(e);
  }
}

/* 日本平面直角座標系 EPSG → [中央経線, 原点緯度] */
const _JP_PLANE = {
  6669:[129.5,33],  6670:[131,33],          6671:[132+10/60,36],
  6672:[133.5,33],  6673:[134+20/60,36],    6674:[136,36],
  6675:[137+10/60,36], 6676:[138.5,36],     6677:[139+50/60,36],
  6678:[140+50/60,40], 6679:[140.25,44],    6680:[142.25,44],
  6681:[144.25,44], 6682:[142,26],
  2443:[129.5,33],  2444:[131,33],          2445:[132+10/60,36],
  2446:[133.5,33],  2447:[134+20/60,36],    2448:[136,36],
  2449:[137+10/60,36], 2450:[138.5,36],     2451:[139+50/60,36],
  2452:[140+50/60,40], 2453:[140.25,44],    2454:[142.25,44],
  2455:[144.25,44], 2456:[142,26],
};

function _applyCoordTransform(geom, fn) {
  const t = coords => typeof coords[0] === 'number' ? fn(coords) : coords.map(t);
  return { ...geom, coordinates: t(geom.coordinates) };
}

/* 日本平面直角座標系→WGS84 変換関数を返す（ゾーン自動判定対応） */
async function _resolveJpPlaneTransform(testCoord, epsgId) {
  if (!window.proj4) {
    await _loadScript('https://unpkg.com/proj4@2.9.0/dist/proj4.js');
  }
  const inJapan = lon => lon > 120 && lon < 155;
  const makeFn = (zone, swap) => {
    const pstr = `+proj=tmerc +lat_0=${zone[1]} +lon_0=${zone[0]} +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs`;
    const proj = c => proj4(pstr, '+proj=longlat +datum=WGS84').forward(c);
    return swap ? c => proj([c[1], c[0]]) : c => proj([c[0], c[1]]);
  };
  const tryZone = (id) => {
    const zone = _JP_PLANE[id]; if (!zone) return null;
    const pstr = `+proj=tmerc +lat_0=${zone[1]} +lon_0=${zone[0]} +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs`;
    const proj = c => proj4(pstr, '+proj=longlat +datum=WGS84').forward(c);
    const t1 = proj([testCoord[0], testCoord[1]]);
    if (inJapan(t1[0])) return { fn: makeFn(zone, false), epsgId: id };
    const t2 = proj([testCoord[1], testCoord[0]]);
    if (inJapan(t2[0])) return { fn: makeFn(zone, true), epsgId: id };
    return null;
  };
  if (epsgId) { const r = tryZone(epsgId); if (r) return r; }
  for (const id of Object.keys(_JP_PLANE)) { const r = tryZone(id); if (r) return r; }
  return null;
}

async function _loadGPKG(file) {
  if (!file) return;
  toast('GeoPackage読み込み中...', 10000);
  try {
    if (!window.initSqlJs) {
      await _loadScript('https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.2/sql-wasm.js');
    }
    if (!window._sqlJs) {
      window._sqlJs = await window.initSqlJs({
        locateFile: f => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.2/${f}`
      });
    }
    const db = new window._sqlJs.Database(new Uint8Array(await file.arrayBuffer()));

    let gcRes;
    try { gcRes = db.exec('SELECT table_name, column_name, srs_id FROM gpkg_geometry_columns'); }
    catch(e) { toast('GeoPackage形式が不正です', 2500); db.close(); return; }

    if (!gcRes.length || !gcRes[0].values.length) {
      toast('フィーチャレイヤが見つかりません', 2500); db.close(); return;
    }

    const features = [];
    for (const [tbl, geomCol, srsId] of gcRes[0].values) {
      const res = db.exec(`SELECT * FROM "${tbl}"`);
      if (!res.length) continue;
      const cols = res[0].columns;
      const gi = cols.indexOf(geomCol);
      for (const row of res[0].values) {
        if (!row[gi]) continue;
        try {
          const bytes = row[gi] instanceof Uint8Array ? row[gi] : new Uint8Array(row[gi]);
          const geom = _gpkgGeomToGeoJSON(bytes);
          if (!geom) continue;
          const props = { _srs_id: srsId };
          cols.forEach((c, i) => { if (i !== gi) props[c] = row[i]; });
          features.push({ type: 'Feature', geometry: geom, properties: props });
        } catch(e) { /* skip */ }
      }
    }
    db.close();
    if (!features.length) { toast('ジオメトリが見つかりません', 2500); return; }

    /* 座標が度の範囲外 → 平面直角座標系とみなして再投影を試みる */
    let testCoord = features[0].geometry.coordinates;
    while (Array.isArray(testCoord[0])) testCoord = testCoord[0];
    const isProjected = Math.abs(testCoord[0]) > 180 || Math.abs(testCoord[1]) > 90;

    if (isProjected) {
      const srsId = gcRes[0].values[0][2];
      const result = await _resolveJpPlaneTransform(testCoord, srsId);
      if (!result) {
        toast(`⚠ 座標系(EPSG:${srsId})に対応していません。WGS84/JGD2011に変換してください。`, 6000);
        return;
      }
      for (let f of features) {
        f.geometry = _applyCoordTransform(f.geometry, result.fn);
      }
      toast(`GeoPackage読み込み完了（${features.length}件, EPSG:${result.epsgId}→WGS84）`, 2500);
    } else {
      toast(`GeoPackage読み込み完了（${features.length}件）`, 2000);
    }

    _renderVectorLayer({ type: 'FeatureCollection', features }, file.name);
  } catch (e) {
    toast('GeoPackageの読み込みに失敗しました', 2500);
    console.error(e);
  }
}

/* GeoPackage バイナリジオメトリ → GeoJSON geometry */
function _gpkgGeomToGeoJSON(bytes) {
  if (bytes[0] !== 0x47 || bytes[1] !== 0x50) return null; // 'GP' magic
  const flags = bytes[3];
  if ((flags >> 4) & 1) return null; // empty geometry
  const envSizes = [0, 32, 48, 48, 64];
  const wkbOff = 8 + (envSizes[(flags >> 1) & 7] || 0);
  const dv = new DataView(bytes.buffer, bytes.byteOffset + wkbOff);
  return _wkbParse(dv, { o: 0 }).geom;
}

function _wkbParse(dv, s) {
  const le = dv.getUint8(s.o) === 1; s.o++;
  const tc = le ? dv.getUint32(s.o, true) : dv.getUint32(s.o, false); s.o += 4;
  if (tc & 0x20000000) s.o += 4; // skip embedded SRID

  const raw = tc & 0xFFFF;
  let bt = raw > 3000 ? raw - 3000 : raw > 2000 ? raw - 2000 : raw > 1000 ? raw - 1000 : raw;
  const nd = raw > 3000 ? 4 : (raw > 1000 || (tc & 0x80000000) || (tc & 0x40000000)) ? 3 : 2;
  const st = nd * 8;

  const rf = o => le ? dv.getFloat64(o, true) : dv.getFloat64(o, false);
  const ri = o => le ? dv.getUint32(o, true) : dv.getUint32(o, false);
  const rPt  = () => { const p = [rf(s.o), rf(s.o + 8)]; s.o += st; return p; };
  const rPts = () => { const n = ri(s.o); s.o += 4; const a = []; for(let i=0;i<n;i++) a.push(rPt()); return a; };

  switch (bt) {
    case 1: return { geom: { type: 'Point', coordinates: rPt() } };
    case 2: return { geom: { type: 'LineString', coordinates: rPts() } };
    case 3: {
      const n = ri(s.o); s.o += 4;
      const rings = []; for(let i=0;i<n;i++) rings.push(rPts());
      return { geom: { type: 'Polygon', coordinates: rings } };
    }
    case 4: {
      const n = ri(s.o); s.o += 4;
      const pts = []; for(let i=0;i<n;i++) pts.push(_wkbParse(dv,s).geom.coordinates);
      return { geom: { type: 'MultiPoint', coordinates: pts } };
    }
    case 5: {
      const n = ri(s.o); s.o += 4;
      const ls = []; for(let i=0;i<n;i++) ls.push(_wkbParse(dv,s).geom.coordinates);
      return { geom: { type: 'MultiLineString', coordinates: ls } };
    }
    case 6: {
      const n = ri(s.o); s.o += 4;
      const ps = []; for(let i=0;i<n;i++) ps.push(_wkbParse(dv,s).geom.coordinates);
      return { geom: { type: 'MultiPolygon', coordinates: ps } };
    }
    default: return { geom: null };
  }
}

/* ─── GPSログ・GPXインポート ─── */
let _trackSegments = [], _trackLines = [], _trackActive = false, _importedTrackLine = null;
let currentLocationMarker = null, currentLocationCircle = null, _lastKnownPos = null;
let _watchId = null, _follow = false, _gpsInitDone = false, _lastProgrammaticPan = 0;
let _lastTrackPoint = null; // 速度チェック用（直前の記録点）

const GPS_MAX_LOG_ACCURACY = 50; // m: これ以上精度が悪い点は記録しない
const GPS_MAX_JUMP_SPEED   = 50; // m/s: これ以上の移動速度は飛びと判定（=180km/h）

function _latLngDistM(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const φ1 = lat1 * Math.PI / 180, φ2 = lat2 * Math.PI / 180;
  const dφ = (lat2 - lat1) * Math.PI / 180, dλ = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dφ/2)**2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ/2)**2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/* ─── ウェイポイント・調査セッション ─── */
let _waypoints = [];       // [{lat, lng, comment, ts, marker}]
let _surveyId = null;      // IndexedDB のID（null = 未保存）
let _surveyName = '';      // 調査名
let _surveyFolderId = null; // 調査の所属フォルダID
let _surveyStartedAt = null;
let _autoSaveTimer = null;

/* IndexedDB ラッパー
   Android対策: ブラウザが接続を閉じた（カメラアプリへの切替・メモリ不足など）場合に自動で開き直す。
   書き込みはトランザクション完了まで待ち、容量不足などの失敗を確実に呼び出し元へ返す。 */
const _IDB_NAME = 'miyagi-surveys', _IDB_STORE = 'surveys', _IDB_FOLDER_STORE = 'folders';
let _idb = null;

/* エラーを「名前: 内容」の文字列にする（画面表示用） */
function _errText(e) {
  if (!e) return '不明なエラー';
  const n = e.name || '', m = e.message || '';
  return n && m ? `${n}: ${m}` : (n || m || String(e));
}

function _openIDB() {
  if (_idb) return Promise.resolve(_idb);
  return new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(_IDB_NAME, 2); } catch (e) { reject(e); return; }
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(_IDB_STORE))
        db.createObjectStore(_IDB_STORE, { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains(_IDB_FOLDER_STORE))
        db.createObjectStore(_IDB_FOLDER_STORE, { keyPath: 'id', autoIncrement: true });
    };
    req.onsuccess = e => {
      const db = e.target.result;
      db.onclose = () => { if (_idb === db) _idb = null; };
      db.onversionchange = () => { db.close(); if (_idb === db) _idb = null; };
      _idb = db; resolve(db);
    };
    req.onerror   = e => reject(e.target.error || new Error('IndexedDB を開けません'));
    req.onblocked = () => reject(new Error('IndexedDB が他のタブで使用中です。他のタブを閉じてください'));
  });
}
/* fn(db) を実行。接続が閉じていた場合は開き直して1回だけやり直す */
async function _idbRun(fn) {
  for (let i = 0; ; i++) {
    const db = await _openIDB();
    try { return await fn(db); }
    catch (e) {
      const closed = e && (e.name === 'InvalidStateError' || e.name === 'TransactionInactiveError' || /clos/i.test(e.message || ''));
      if (i === 0 && closed) { try { db.close(); } catch (_) {} _idb = null; continue; }
      throw e;
    }
  }
}
/* 1つのトランザクションを実行し、完了（commit）まで待つ */
function _idbTx(db, stores, mode, work) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error || new Error('保存が中断されました'));
    tx.onerror = () => {};   // 詳細は onabort で受ける
    work(tx, v => { result = v; });
  });
}
function _idbPut(obj) {
  if (obj.id == null) delete obj.id;
  return _idbRun(db => _idbTx(db, _IDB_STORE, 'readwrite', (tx, ret) => {
    const st = tx.objectStore(_IDB_STORE);
    const req = obj.id != null ? st.put(obj) : st.add(obj);
    req.onsuccess = e => { obj.id = e.target.result; ret(obj); };
  }));
}
function _idbGetAll() {
  return _idbRun(db => _idbTx(db, _IDB_STORE, 'readonly', (tx, ret) => {
    tx.objectStore(_IDB_STORE).getAll().onsuccess = e => ret([...e.target.result].reverse());
  }));
}
function _idbDelete(id) {
  return _idbRun(db => _idbTx(db, _IDB_STORE, 'readwrite', tx => { tx.objectStore(_IDB_STORE).delete(id); }));
}
function _idbPutFolder(obj) {
  if (obj.id == null) delete obj.id;
  return _idbRun(db => _idbTx(db, _IDB_FOLDER_STORE, 'readwrite', (tx, ret) => {
    const st = tx.objectStore(_IDB_FOLDER_STORE);
    const req = obj.id != null ? st.put(obj) : st.add(obj);
    req.onsuccess = e => { obj.id = e.target.result; ret(obj); };
  }));
}
function _idbGetAllFolders() {
  return _idbRun(db => _idbTx(db, _IDB_FOLDER_STORE, 'readonly', (tx, ret) => {
    tx.objectStore(_IDB_FOLDER_STORE).getAll().onsuccess = e => ret([...e.target.result]);
  }));
}
function _idbDeleteFolder(id) {
  return _idbRun(db => _idbTx(db, _IDB_FOLDER_STORE, 'readwrite', tx => { tx.objectStore(_IDB_FOLDER_STORE).delete(id); }));
}
async function _idbOrphanSurveys(folderId) {
  const surveys = await _idbGetAll();
  const toUpdate = surveys.filter(s => s.folderId === folderId);
  if (!toUpdate.length) return;
  return _idbRun(db => _idbTx(db, _IDB_STORE, 'readwrite', tx => {
    const store = tx.objectStore(_IDB_STORE);
    for (const s of toUpdate) { s.folderId = null; store.put(s); }
  }));
}
/* ブラウザによる保存データの自動削除を避けるよう要求（対応ブラウザのみ） */
try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (_) {}

/* 調査の保存（即時）。保存できたら true、保存するものが無ければ null、失敗したら例外 */
async function _saveSurveyNow() {
  if (!_surveyName && !_totalPoints() && !_waypoints.length) return null;
  const survey = {
    name: _surveyName || new Date().toLocaleString('ja-JP'),
    folderId: _surveyFolderId ?? null,
    startedAt: _surveyStartedAt || new Date().toISOString(),
    savedAt: new Date().toISOString(),
    segments: _trackSegments.map(s => s.map(p => ({ lat: p.lat, lng: p.lng, ts: p.ts }))),
    waypoints: _waypoints.map(w => ({ lat: w.lat, lng: w.lng, comment: w.comment, ts: w.ts, photoData: w.photoData || null })),
  };
  // id は「あるときだけ」付ける。値が undefined の id を持たせると Chrome(Android) は DataError で保存を拒否する
  if (_surveyId != null) survey.id = _surveyId;
  const saved = await _idbPut(survey);
  _surveyId = saved.id;
  return true;
}

/* 自動保存（debounce 500ms）。失敗したときは画面に出す（10秒に1回まで） */
let _lastSaveErrToast = 0;
function _autoSaveSurvey() {
  clearTimeout(_autoSaveTimer);
  _autoSaveTimer = setTimeout(async () => {
    try { await _saveSurveyNow(); }
    catch (e) {
      console.error('自動保存失敗:', e);
      if (Date.now() - _lastSaveErrToast > 10000) {
        _lastSaveErrToast = Date.now();
        toast('⚠️ 保存に失敗しました\n' + _errText(e), 7000);
      }
    }
  }, 500);
}

/* ファイル保存（Android対策: リンクをDOMに追加してクリックし、少し後で解放する） */
function _downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 60000);
}

/* 画像を最大1200pxにリサイズしてJPEG base64で返す */
function _compressImage(file) {
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const MAX = 1200;
      let w = img.width, h = img.height;
      if (w > MAX || h > MAX) {
        if (w > h) { h = Math.round(h * MAX / w); w = MAX; }
        else { w = Math.round(w * MAX / h); h = MAX; }
      }
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      cv.getContext('2d').drawImage(img, 0, 0, w, h);
      resolve(cv.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

/* ウェイポイント追加 */
function _addWaypoint(latlng, comment, photoData = null) {
  const ts = new Date().toISOString();
  const hasPhoto = !!photoData;
  const marker = L.circleMarker([latlng.lat, latlng.lng], {
    radius: 9,
    color:       hasPhoto ? '#1565c0' : '#e65100',
    fillColor:   hasPhoto ? '#42a5f5' : '#ff9800',
    fillOpacity: 0.95, weight: 2, pane: 'gpxPane'
  }).addTo(map);
  let popup = comment ? `<b>${hasPhoto ? '📷' : '📍'} ${comment}</b>` : (hasPhoto ? '<b>📷 写真</b>' : '');
  if (hasPhoto) popup += `<br><img src="${photoData}" style="max-width:220px;border-radius:6px;margin-top:5px;display:block">`;
  if (popup) marker.bindPopup(popup);
  _waypoints.push({ lat: latlng.lat, lng: latlng.lng, comment, ts, photoData, marker });
  _autoSaveSurvey();
}
function _clearWaypoints() {
  _waypoints.forEach(w => { try { map.removeLayer(w.marker); } catch (_) {} });
  _waypoints = [];
}

/* ウェイポイントダイアログ
 * initialPhoto: カメラボタンから呼ばれた場合は写真データを最初から渡す */
function _showWaypointDialog(latlng, initialPhoto = null) {
  let photoData = initialPhoto;

  const titleIcon = photoData ? '📷' : '📍';
  const titleText = photoData ? '写真ポイントを追加' : 'ポイントを追加';

  const ov = document.createElement('div');
  ov.className = 'survey-overlay';
  ov.innerHTML = `<div class="survey-dialog">
    <div class="survey-dialog-title">${titleIcon} ${titleText}</div>
    <input id="wptInput" type="text" placeholder="コメント（任意）" maxlength="80">
    <div id="wptPhotoWrap" style="${photoData ? '' : 'display:none;'}margin-top:6px">
      <img id="wptPhotoImg" style="max-width:100%;border-radius:8px;display:block" ${photoData ? `src="${photoData}"` : ''}>
      <button id="wptPhotoRemove" class="survey-hbtn survey-del" style="margin-top:5px;font-size:11px">✕ 写真を削除</button>
    </div>
    <div class="survey-dialog-btns">
      <button id="wptCancel">キャンセル</button>
      <button id="wptOk" class="survey-ok">追加</button>
    </div>
  </div>`;
  document.body.appendChild(ov);

  const inp  = ov.querySelector('#wptInput');
  const wrap = ov.querySelector('#wptPhotoWrap');

  setTimeout(() => inp.focus(), 80);

  ov.querySelector('#wptPhotoRemove').onclick = () => {
    photoData = null;
    wrap.style.display = 'none';
  };

  const doAdd = () => { const c = inp.value.trim(); ov.remove(); _addWaypoint(latlng, c, photoData); };
  ov.querySelector('#wptOk').onclick = doAdd;
  ov.querySelector('#wptCancel').onclick = () => ov.remove();
  inp.onkeydown = e => { if (e.key === 'Enter') doAdd(); if (e.key === 'Escape') ov.remove(); };
  ov.onclick = e => { if (e.target === ov) ov.remove(); };
}


/* 調査管理モーダル（フォルダ + 名前設定 + 履歴） */
async function _showSurveyManager() {
  let surveys, folders;
  try {
    [surveys, folders] = await Promise.all([_idbGetAll(), _idbGetAllFolders()]);
  } catch (e) { console.error(e); toast('履歴の読み込みに失敗しました\n' + _errText(e), 7000); return; }

  const ov = document.createElement('div');
  ov.className = 'survey-overlay';
  document.body.appendChild(ov);

  const hasCurrent = _totalPoints() > 0 || _waypoints.length > 0;

  const esc = s => (s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

  const renderSurveyRow = s => {
    const pts = s.segments.reduce((n, sg) => n + sg.length, 0);
    const d   = new Date(s.startedAt).toLocaleString('ja-JP', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' });
    return `<div class="survey-row">
      <div class="survey-row-info"><b>${esc(s.name)}</b><span>${d} ｜ ${pts}pt ${s.waypoints.length}wpt</span></div>
      <div class="survey-row-btns">
        <button class="survey-hbtn" data-id="${s.id}" data-action="load">🗺 表示</button>
        <button class="survey-hbtn" data-id="${s.id}" data-action="gpx">💾 GPX</button>
        <button class="survey-hbtn survey-del" data-id="${s.id}" data-action="del">🗑</button>
      </div>
    </div>`;
  };

  const renderGrouped = () => {
    let html = '';
    for (const folder of folders) {
      const fs = surveys.filter(s => s.folderId === folder.id);
      html += `<div class="survey-folder-header">
        <span>📁 ${esc(folder.name)}</span>
        <div class="survey-folder-actions">
          ${fs.length ? `<button class="survey-hbtn" data-folder-id="${folder.id}" data-action="folder-zip">📥 ZIPダウンロード</button>` : ''}
          <button class="survey-hbtn survey-del" data-folder-id="${folder.id}" data-action="folder-del">🗑 削除</button>
        </div>
      </div>`;
      html += fs.length ? fs.map(renderSurveyRow).join('') : '<div class="survey-empty-folder">（調査なし）</div>';
    }
    const unclassified = surveys.filter(s => !s.folderId);
    if (unclassified.length) {
      html += `<div class="survey-folder-header">
        <span>📁 未分類</span>
        <div class="survey-folder-actions">
          <button class="survey-hbtn" data-folder-id="" data-action="folder-zip">📥 ZIPダウンロード</button>
        </div>
      </div>`;
      html += unclassified.map(renderSurveyRow).join('');
    }
    if (!html) html = '<div class="survey-empty">保存された調査はありません</div>';
    return html;
  };

  // 入力途中の調査名・フォルダ選択（フォルダを作って画面を作り直しても消えないように保持）
  let draftName = _surveyName, draftFolder = _surveyFolderId;
  const folderOptions = () => folders.map(f =>
    `<option value="${f.id}" ${draftFolder === f.id ? 'selected' : ''}>${esc(f.name)}</option>`
  ).join('');

  const buildContent = () => {
    const curHtml = hasCurrent ? `
      <div class="survey-section-title">現在の調査</div>
      <div class="survey-cur-row">
        <input id="surveyNameInp" type="text" placeholder="調査名（未設定）" maxlength="40" value="${esc(draftName)}">
      </div>
      <div class="survey-cur-row">
        <select id="surveyFolderSel" class="survey-folder-sel">
          <option value="">── 未分類 ──</option>
          ${folderOptions()}
        </select>
        <button id="surveyNameSave" class="survey-ok survey-hbtn">保存</button>
      </div>` : '';
    return `<div class="survey-history-box">
      <div class="survey-history-title">🗂 調査管理</div>
      <button id="newFolderBtn" class="survey-hbtn survey-new-folder-btn">📁 新しいフォルダを作成</button>
      ${curHtml}
      <div class="survey-section-title" style="margin-top:6px">調査履歴</div>
      <div id="surveyGroupedList" class="survey-history-list">${renderGrouped()}</div>
      <button id="surveyManagerClose" class="survey-hbtn" style="margin-top:6px">閉じる</button>
    </div>`;
  };

  const refresh = () => { ov.innerHTML = buildContent(); bindEvents(); };
  refresh();

  function bindEvents() {
    const nameInp = ov.querySelector('#surveyNameInp'), folderSel = ov.querySelector('#surveyFolderSel');
    if (nameInp) nameInp.oninput = () => { draftName = nameInp.value; };
    if (folderSel) folderSel.onchange = () => { draftFolder = folderSel.value ? parseInt(folderSel.value) : null; };
    ov.querySelector('#surveyManagerClose').onclick = () => ov.remove();
    ov.onclick = e => { if (e.target === ov) ov.remove(); };

    ov.querySelector('#newFolderBtn').onclick = () => {
      const btn = ov.querySelector('#newFolderBtn');
      const row = document.createElement('div');
      row.className = 'survey-cur-row';
      row.innerHTML = `<input id="newFolderInp" type="text" placeholder="フォルダ名を入力" maxlength="40" enterkeyhint="done" style="flex:1">
        <button id="newFolderCancel" class="survey-hbtn">✕</button>
        <button id="newFolderOk" class="survey-ok survey-hbtn">作成</button>`;
      btn.replaceWith(row);
      const inp = row.querySelector('#newFolderInp');
      setTimeout(() => inp.focus(), 50);
      const doCreate = async () => {
        const name = inp.value.trim();
        if (!name) { inp.focus(); return; }
        try {
          const folder = await _idbPutFolder({ name, createdAt: new Date().toISOString() });
          folders.push(folder);
          draftFolder = folder.id;   // 作ったフォルダを選択状態にする
          refresh();
          toast(`フォルダ「${name}」を作成しました`, 2000);
        } catch (e) {
          console.error(e);
          toast('フォルダを作成できませんでした\n' + _errText(e), 7000);
        }
      };
      row.querySelector('#newFolderOk').onclick = doCreate;
      row.querySelector('#newFolderCancel').onclick = refresh;
      inp.onkeydown = e => { if (e.key === 'Enter') doCreate(); if (e.key === 'Escape') refresh(); };
    };

    if (hasCurrent) {
      ov.querySelector('#surveyNameSave').onclick = async () => {
        const n = ov.querySelector('#surveyNameInp').value.trim();
        const fid = ov.querySelector('#surveyFolderSel').value;
        if (n) { _surveyName = n; if (!_surveyStartedAt) _surveyStartedAt = new Date().toISOString(); }
        _surveyFolderId = fid ? parseInt(fid) : null;
        clearTimeout(_autoSaveTimer);
        try {
          await _saveSurveyNow();
          const fname = folders.find(f => f.id === _surveyFolderId)?.name || '未分類';
          toast(`保存しました（${_surveyName || '調査名なし'} ／ ${fname}）`, 3000);
          ov.remove(); _buildTrackCtrl();
        } catch (e) {
          console.error(e);
          toast('保存に失敗しました\n' + _errText(e), 7000);
        }
      };
    }

    ov.querySelector('#surveyGroupedList').addEventListener('click', async e => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;

      if (action === 'load') {
        const s = surveys.find(x => x.id === parseInt(btn.dataset.id));
        if (s) { ov.remove(); _loadSurveyOnMap(s); }

      } else if (action === 'gpx') {
        const s = surveys.find(x => x.id === parseInt(btn.dataset.id));
        if (s) _exportSurveyGPX(s);

      } else if (action === 'del') {
        const id = parseInt(btn.dataset.id);
        const s  = surveys.find(x => x.id === id);
        if (!s || !confirm(`「${s.name}」を削除しますか？`)) return;
        await _idbDelete(id);
        surveys = surveys.filter(x => x.id !== id);
        ov.querySelector('#surveyGroupedList').innerHTML = renderGrouped();

      } else if (action === 'folder-zip') {
        const raw = btn.dataset.folderId;
        const fid = raw === '' ? null : parseInt(raw);
        const fs  = surveys.filter(s => (s.folderId ?? null) === fid);
        const folder = folders.find(f => f.id === fid);
        _exportFolderZip(fs, fid === null ? '未分類' : (folder?.name || 'フォルダ'));

      } else if (action === 'folder-del') {
        const fid = parseInt(btn.dataset.folderId);
        const folder = folders.find(f => f.id === fid);
        const fSurveys = surveys.filter(s => s.folderId === fid);
        const msg = fSurveys.length
          ? `「${folder?.name}」フォルダを削除しますか？\n（調査${fSurveys.length}件は未分類に移動します）`
          : `「${folder?.name}」フォルダを削除しますか？`;
        if (!confirm(msg)) return;
        await _idbOrphanSurveys(fid);
        await _idbDeleteFolder(fid);
        surveys.forEach(s => { if (s.folderId === fid) s.folderId = null; });
        folders = folders.filter(f => f.id !== fid);
        if (_surveyFolderId === fid) _surveyFolderId = null;
        ov.querySelector('#surveyGroupedList').innerHTML = renderGrouped();
      }
    });
  }
}



/* 調査を地図に読み込み */
function _loadSurveyOnMap(survey) {
  _clearWaypoints();
  _trackLines.forEach(l => { try { map.removeLayer(l); } catch (_) {} });
  _trackLines = []; _trackSegments = [];
  _trackSegments = survey.segments.map(s => s.map(p => ({ lat: p.lat, lng: p.lng, ts: p.ts })));
  _trackSegments.forEach((seg, i) => {
    if (seg.length >= 2)
      _trackLines[i] = L.polyline(seg.map(p => [p.lat, p.lng]),
        { color: '#e53935', weight: 4, opacity: 0.85, pane: 'gpxPane' }).addTo(map);
  });
  survey.waypoints.forEach(w => _addWaypoint({ lat: w.lat, lng: w.lng }, w.comment, w.photoData || null));
  const allPts = _trackSegments.flat();
  if (allPts.length) map.fitBounds(L.latLngBounds(allPts.map(p => [p.lat, p.lng])), { padding: [20, 20] });
  _surveyId = survey.id; _surveyName = survey.name; _surveyFolderId = survey.folderId ?? null; _surveyStartedAt = survey.startedAt;
  toast(`「${survey.name}」を読み込みました`, 2000);
  _buildTrackCtrl();
}

/* GPX XML 生成（共通） waypoints に photoFile フィールドがあれば <link> を追加 */
function _buildGPX(survey) {
  const esc = s => (s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="GeoForest Map" xmlns="http://www.topografix.com/GPX/1/1">\n`;
  for (const w of survey.waypoints) {
    xml += `  <wpt lat="${w.lat}" lon="${w.lng}">\n    <time>${w.ts}</time>\n`;
    if (w.comment) xml += `    <name>${esc(w.comment)}</name>\n    <cmt>${esc(w.comment)}</cmt>\n`;
    if (w.photoFile) xml += `    <link href="photos/${esc(w.photoFile)}"><text>${esc(w.comment || 'photo')}</text></link>\n`;
    xml += `  </wpt>\n`;
  }
  xml += `  <trk><name>${esc(survey.name)}</name>\n`;
  for (const seg of survey.segments) {
    if (!seg.length) continue;
    xml += `    <trkseg>\n`;
    for (const p of seg) xml += `      <trkpt lat="${p.lat}" lon="${p.lng}"><time>${p.ts}</time></trkpt>\n`;
    xml += `    </trkseg>\n`;
  }
  xml += `  </trk>\n</gpx>`;
  return xml;
}

/* 調査1件分のZIPコンテンツを準備（pins.json/csv + GPX トラック + 写真） */
function _buildSurveyZipContent(survey) {
  const photos = [];
  const startDate = new Date(survey.startedAt);
  const timeStr = startDate.toTimeString().slice(0, 8).replace(/:/g, '');

  const pins = survey.waypoints.map((w, i) => {
    let photoPath = null;
    if (w.photoData) {
      const ts = new Date(w.ts || survey.startedAt);
      const d  = ts.toISOString().slice(0, 10).replace(/-/g, '');
      const t  = ts.toTimeString().slice(0, 8).replace(/:/g, '');
      const fname = `photos/IMG_${d}_${t}_${String(i + 1).padStart(3, '0')}.jpg`;
      photos.push({ fname, dataUrl: w.photoData });
      photoPath = fname;
    }
    return {
      id:     String(new Date(w.ts || survey.startedAt).getTime()).padEnd(16, '0'),
      lat:    w.lat, lon: w.lng,
      time:   w.ts || survey.startedAt,
      memo:   w.comment || '',
      photo:  photoPath,
      hidden: false,
    };
  });

  const pinsJson = JSON.stringify(pins);
  const pinsCsv  = ['no,lat,lon,time,type,memo,photo',
    ...pins.map((p, i) =>
      `${i + 1},${p.lat},${p.lon},${p.time},${p.photo ? 'photo' : 'pin'},${p.memo},${p.photo || ''}`)
  ].join('\n') + '\n';

  return {
    gpxName:    `track_${timeStr}.gpx`,
    gpxContent: _buildGPX({ ...survey, waypoints: [] }),
    pinsJson, pinsCsv, photos,
  };
}

/* 個別 GPX 書き出し */
function _exportSurveyGPX(survey) {
  _downloadBlob(new Blob([_buildGPX(survey)], { type: 'application/gpx+xml' }),
    `${new Date(survey.startedAt).toISOString().slice(0,10)}_${survey.name.replace(/[^\w぀-鿿]/g,'_')}.gpx`);
}
function _exportCurrentGPX() {
  if (!_totalPoints() && !_waypoints.length) { toast('記録がありません', 1500); return; }
  _exportSurveyGPX({
    name: _surveyName || new Date().toLocaleString('ja-JP'),
    startedAt: _surveyStartedAt || new Date().toISOString(),
    segments: _trackSegments,
    waypoints: _waypoints,
  });
}

/* フォルダを ZIP でダウンロード（調査ごとサブフォルダ・モバイル互換形式） */
async function _exportFolderZip(surveys, folderName) {
  if (!surveys.length) { toast('調査データがありません', 1500); return; }
  toast('ZIP 作成中...', 3000);
  try {
    const zip = new JSZip();
    for (const s of surveys) {
      const date = new Date(s.startedAt).toISOString().slice(0, 10);
      const safeName = s.name.replace(/[^\w぀-鿿]/g, '_');
      const dir = `${date}_${safeName}/`;
      const { gpxName, gpxContent, pinsJson, pinsCsv, photos } = _buildSurveyZipContent(s);
      zip.file(`${dir}${gpxName}`, gpxContent);
      zip.file(`${dir}pins.json`, pinsJson);
      zip.file(`${dir}pins.csv`,  pinsCsv);
      for (const { fname, dataUrl } of photos) {
        zip.file(`${dir}${fname}`, dataUrl.split(',')[1], { base64: true });
      }
    }
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    _downloadBlob(blob, `${folderName.replace(/[^\w぀-鿿]/g, '_')}_${new Date().toISOString().slice(0, 10)}.zip`);
    toast('ZIPを保存しました（端末のダウンロードに入ります）', 3000);
  } catch (e) { toast('ZIP作成に失敗しました\n' + _errText(e), 7000); console.error(e); }
}

function _currentSeg() { return _trackSegments.length ? _trackSegments[_trackSegments.length - 1] : null; }
function _totalPoints() { return _trackSegments.reduce((s, seg) => s + seg.length, 0); }

function _updateTrackLine() {
  const seg = _currentSeg();
  if (!seg || seg.length < 2) return;
  const idx = _trackSegments.length - 1;
  const latlngs = seg.map(p => [p.lat, p.lng]);
  if (_trackLines[idx]) { _trackLines[idx].setLatLngs(latlngs); }
  else { _trackLines[idx] = L.polyline(latlngs, { color: '#e53935', weight: 4, opacity: 0.85, pane: 'gpxPane' }).addTo(map); }
}


function _importGPX(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const gpx  = new DOMParser().parseFromString(e.target.result, 'application/xml');
      const segs = Array.from(gpx.querySelectorAll('trkseg'));
      const latlngs = segs.map(seg =>
        Array.from(seg.querySelectorAll('trkpt')).map(p => [
          parseFloat(p.getAttribute('lat')), parseFloat(p.getAttribute('lon'))
        ])
      ).filter(s => s.length > 0);
      const totalPts = latlngs.reduce((n, s) => n + s.length, 0);
      if (!totalPts) { toast('トラックポイントが見つかりません', 2500); return; }
      if (_importedTrackLine) map.removeLayer(_importedTrackLine);
      _importedTrackLine = L.polyline(latlngs, { color: '#e53935', weight: 4, opacity: 0.9, pane: 'gpxPane' }).addTo(map);
      map.fitBounds(_importedTrackLine.getBounds(), { padding: [40, 40] });
      toast(`GPX読み込み完了（${totalPts}点・${latlngs.length}区間）`, 2000);
      _buildTrackCtrl();
    } catch(_) { toast('GPXの読み込みに失敗しました', 2500); }
  };
  reader.readAsText(file);
}

function _appendImportBtn(div) {
  const lbl = document.createElement('label');
  lbl.className = 'track-btn'; lbl.textContent = '📂 ファイル読込';
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.gpx,.tif,.tiff,.geojson,.json,.gpkg,.zip';
  inp.style.display = 'none';
  inp.onchange = e => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    const name = file.name.toLowerCase();
    if (name.endsWith('.gpx')) _importGPX(file);
    else if (name.endsWith('.tif') || name.endsWith('.tiff')) _loadGeoTIFF(file);
    else if (name.endsWith('.geojson') || name.endsWith('.json')) _loadGeoJSON(file);
    else if (name.endsWith('.gpkg')) _loadGPKG(file);
    else if (name.endsWith('.zip')) _loadSurveyZip(file);
  };
  lbl.appendChild(inp); div.appendChild(lbl);
}

/* ZIPレイヤをパネルに追加 */
function _addZipEntry(name, polylines, markers) {
  const ui = window._zipUi;
  if (!ui) return;
  [ui.sep, ui.lbl, ui.list].forEach(el => { el.style.display = ''; });

  const item = document.createElement('div');
  item.className = 'zip-entry';
  const nameEl = document.createElement('span');
  nameEl.className = 'zip-name';
  nameEl.textContent = `📦 ${name}`;
  const btn = document.createElement('button');
  btn.className = 'zip-remove'; btn.textContent = '✕';
  btn.addEventListener('click', () => {
    polylines.forEach(p => { try { map.removeLayer(p); } catch (_) {} });
    markers.forEach(m =>  { try { map.removeLayer(m); } catch (_) {} });
    item.remove();
    if (!ui.list.children.length) [ui.sep, ui.lbl, ui.list].forEach(el => { el.style.display = 'none'; });
  });
  item.append(nameEl, btn);
  ui.list.appendChild(item);
}

/* ZIP をマップ上に直接展開（トラック＋ピンマーカー） */
async function _expandZipOnMap(file) {
  const zipName = file.name.replace(/\.zip$/i, '');
  toast(`📦 ${zipName} 展開中...`, 2000);
  try {
    const zip      = await JSZip.loadAsync(file);
    const allFiles = Object.keys(zip.files).filter(p => !zip.files[p].dir);
    const gpxPaths = allFiles.filter(p => /(?:^|\/)track[\w]*\.gpx$/i.test(p));

    if (!gpxPaths.length) { toast('GPXデータが見つかりません', 2500); return; }

    const polylines = [], markers = [];

    for (const gpxPath of gpxPaths) {
      const dir     = gpxPath.replace(/[^/]*\.gpx$/i, '');
      const gpxText = await zip.files[gpxPath].async('string');
      const gpx     = new DOMParser().parseFromString(gpxText, 'application/xml');

      for (const seg of gpx.querySelectorAll('trkseg')) {
        const pts = Array.from(seg.querySelectorAll('trkpt')).map(p => [
          parseFloat(p.getAttribute('lat')), parseFloat(p.getAttribute('lon'))
        ]);
        if (pts.length) polylines.push(
          L.polyline(pts, { color: '#1565C0', weight: 3, opacity: 0.8, pane: 'gpxPane' }).addTo(map)
        );
      }

      const pinsFile = zip.files[dir + 'pins.json'];
      const pins = pinsFile ? JSON.parse(await pinsFile.async('string')) : [];
      for (const pin of pins) {
        let photoHtml = '';
        if (pin.photo) {
          const pf = zip.files[dir + pin.photo];
          if (pf) {
            const b64 = await pf.async('base64');
            photoHtml = `<img src="data:image/jpeg;base64,${b64}" style="max-width:220px;border-radius:4px;margin-top:4px;display:block;cursor:zoom-in"
              onclick="document.getElementById('lightboxImg').src=this.src;document.getElementById('lightbox').classList.add('open')">`;
          }
        }
        const timeStr = (pin.time || '').slice(0, 16).replace('T', ' ');
        const popup = `<div style="font-size:13px"><b>${pin.memo || ''}</b>` +
          `<small style="display:block;color:#666">${timeStr}</small>${photoHtml}</div>`;
        markers.push(L.marker([pin.lat, pin.lon]).bindPopup(popup, { maxWidth: 260 }).addTo(map));
      }
    }

    const allPts = [...polylines.flatMap(p => p.getLatLngs().flat()), ...markers.map(m => m.getLatLng())];
    if (allPts.length) map.fitBounds(L.latLngBounds(allPts).pad(0.05));

    _addZipEntry(zipName, polylines, markers);
    toast(`${zipName}（トラック${polylines.length}本・ピン${markers.length}件）`, 3000);
  } catch (e) {
    toast('ZIP展開に失敗しました', 2500);
    console.error(e);
  }
}

/* 調査ZIPの読み込み（モバイル形式 pins.json・旧web形式 GPX wpt 両対応） */
async function _loadSurveyZip(file) {
  toast('ZIP 読み込み中...', 3000);
  try {
    const zip = await JSZip.loadAsync(file);
    const allFiles = Object.keys(zip.files).filter(p => !zip.files[p].dir);

    // track*.gpx を探す（ルート直下 or サブフォルダ）
    const gpxPaths = allFiles.filter(p => /(?:^|\/)track[\w]*\.gpx$/i.test(p));
    if (!gpxPaths.length) { toast('調査データが見つかりません', 2500); return; }

    let loaded = 0;
    for (const gpxPath of gpxPaths) {
      const dir     = gpxPath.replace(/[^/]*\.gpx$/i, ''); // "" or "2026-10-28_調査/"
      const dirBase = dir.replace(/\/$/, '');
      const surveyName = dirBase.replace(/^\d{4}-\d{2}-\d{2}_?/, '') || file.name.replace(/\.zip$/i, '');
      const dateMatch  = dirBase.match(/^(\d{4}-\d{2}-\d{2})/);

      const gpxText = await zip.files[gpxPath].async('string');
      const gpx = new DOMParser().parseFromString(gpxText, 'application/xml');

      // トラック解析
      const segments = [];
      for (const trkseg of gpx.querySelectorAll('trkseg')) {
        const pts = Array.from(trkseg.querySelectorAll('trkpt')).map(p => ({
          lat: parseFloat(p.getAttribute('lat')),
          lng: parseFloat(p.getAttribute('lon')),
          ts:  p.querySelector('time')?.textContent || new Date().toISOString(),
        }));
        if (pts.length) segments.push(pts);
      }

      // ウェイポイント: pins.json 優先（モバイル形式）、なければ GPX wpt（旧web形式）
      const waypoints = [];
      let startedAt = dateMatch ? `${dateMatch[1]}T00:00:00.000Z` : new Date().toISOString();
      const pinsFile = zip.files[dir + 'pins.json'];

      if (pinsFile) {
        const pins = JSON.parse(await pinsFile.async('string'));
        if (pins[0]?.time) startedAt = pins[0].time;
        for (const pin of pins) {
          let photoData = null;
          if (pin.photo) {
            const photoFile = zip.files[dir + pin.photo];
            if (photoFile) photoData = `data:image/jpeg;base64,${await photoFile.async('base64')}`;
          }
          waypoints.push({ lat: pin.lat, lng: pin.lon, comment: pin.memo || '', ts: pin.time || startedAt, photoData });
        }
      } else {
        for (const wpt of gpx.querySelectorAll('wpt')) {
          const lat     = parseFloat(wpt.getAttribute('lat'));
          const lng     = parseFloat(wpt.getAttribute('lon'));
          const comment = wpt.querySelector('name')?.textContent || '';
          const ts      = wpt.querySelector('time')?.textContent || new Date().toISOString();
          const href    = wpt.querySelector('link')?.getAttribute('href') || '';
          let photoData = null;
          if (href) {
            const photoFile = zip.files[dir + href];
            if (photoFile) photoData = `data:image/jpeg;base64,${await photoFile.async('base64')}`;
          }
          waypoints.push({ lat, lng, comment, ts, photoData });
        }
      }

      await _idbPut({ name: surveyName || '読み込み調査', folderId: null, startedAt, savedAt: new Date().toISOString(), segments, waypoints });
      loaded++;
    }

    toast(`${loaded}件の調査を読み込みました`, 2500);
    _showSurveyManager();
  } catch (e) {
    toast('ZIP読み込みに失敗しました', 2500);
    console.error(e);
  }
}

function _buildTrackCtrl() {
  const div = document.getElementById('trackCtrl');
  if (!div) return;
  div.innerHTML = '';
  if (_trackActive) {
    const info = document.createElement('div');
    info.className = 'track-info'; info.id = 'trackInfo';
    const segCount = _trackSegments.length;
    const wptPart  = _waypoints.length ? ` ${_waypoints.length}wpt` : '';
    info.textContent = `🔴 記録中 ${_totalPoints()}点${wptPart}${segCount > 1 ? ' (' + segCount + '区間)' : ''}`;
    div.appendChild(info);
    const stopBtn = document.createElement('button');
    stopBtn.className = 'track-btn'; stopBtn.textContent = '⏹ 停止';
    stopBtn.onclick = () => { _trackActive = false; _autoSaveSurvey(); _buildTrackCtrl(); };
    div.appendChild(stopBtn);
  } else if (_totalPoints() > 0 || _waypoints.length > 0) {
    const resumeBtn = document.createElement('button');
    resumeBtn.className = 'track-btn'; resumeBtn.textContent = '⏺ 続けてログ開始';
    resumeBtn.onclick = () => {
      _trackSegments.push([]); _lastTrackPoint = null; _trackActive = true;
      _startGPS(); toast('新しい区間を開始しました', 1500); _buildTrackCtrl();
    };
    div.appendChild(resumeBtn);
    const gpxBtn = document.createElement('button');
    gpxBtn.className = 'track-btn'; gpxBtn.textContent = '💾 GPX書き出し';
    gpxBtn.onclick = _exportCurrentGPX;
    div.appendChild(gpxBtn);
    const mgrBtn = document.createElement('button');
    mgrBtn.className = 'track-btn'; mgrBtn.textContent = '🗂 管理';
    mgrBtn.onclick = _showSurveyManager;
    div.appendChild(mgrBtn);
    const clrBtn = document.createElement('button');
    clrBtn.className = 'track-btn'; clrBtn.textContent = '🗑 消去';
    clrBtn.onclick = () => {
      _trackSegments = []; _trackLines.forEach(l => { if (l) map.removeLayer(l); }); _trackLines = [];
      _clearWaypoints(); _surveyId = null; _surveyName = ''; _surveyFolderId = null; _surveyStartedAt = null;
      _buildTrackCtrl();
    };
    div.appendChild(clrBtn);
  } else {
    const startBtn = document.createElement('button');
    startBtn.className = 'track-btn'; startBtn.textContent = '⏺ ログ開始';
    startBtn.onclick = () => {
      _surveyStartedAt = new Date().toISOString(); _surveyId = null;
      _trackSegments.push([]); _lastTrackPoint = null; _trackActive = true;
      _startGPS(); toast('ログ記録を開始しました', 1500); _buildTrackCtrl();
    };
    div.appendChild(startBtn);
    _appendImportBtn(div);
    const mgrBtn = document.createElement('button');
    mgrBtn.className = 'track-btn'; mgrBtn.textContent = '🗂 管理';
    mgrBtn.onclick = _showSurveyManager;
    div.appendChild(mgrBtn);
    if (_importedTrackLine) {
      const clrBtn = document.createElement('button');
      clrBtn.className = 'track-btn'; clrBtn.textContent = '🗑 GPX消去';
      clrBtn.onclick = () => { map.removeLayer(_importedTrackLine); _importedTrackLine = null; _buildTrackCtrl(); };
      div.appendChild(clrBtn);
    }
  }
}

const trackControl = L.control({ position: 'bottomright' });
trackControl.onAdd = function() {
  const div = L.DomUtil.create('div', 'track-ctrl');
  div.id = 'trackCtrl';
  L.DomEvent.disableClickPropagation(div);
  L.DomEvent.disableScrollPropagation(div);
  return div;
};
trackControl.addTo(map);
setTimeout(_buildTrackCtrl, 0);

/* ─── カメラ・ポイント・印刷 ボタン群（topleft） ─── */
(function() {
  /* カメラ・ポイントの位置：現在地GPS優先、なければマップ中心 */
  function _currentLatlng() {
    if (_lastKnownPos) {
      return L.latLng(_lastKnownPos.coords.latitude, _lastKnownPos.coords.longitude);
    }
    return map.getCenter();
  }

  /* ポイントボタン */
  function _onPointBtn() {
    _showWaypointDialog(_currentLatlng());
  }

  /* カメラボタン：写真を撮ってからダイアログ */
  const camInput = document.getElementById('cameraInput');
  function _onCameraBtn() {
    // 前回の onChange をリセット
    camInput.value = '';
    camInput.onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      const latlng = _currentLatlng();
      const photoData = await _compressImage(file);
      _showWaypointDialog(latlng, photoData);
    };
    camInput.click();
  }

  /* 印刷ボタン */
  function _onPrintBtn() {
    if (window._openPrintFrame) window._openPrintFrame();
  }

  const actionControl = L.control({ position: 'topleft' });
  actionControl.onAdd = function() {
    const div = L.DomUtil.create('div', 'action-ctrl');
    [
      { id: 'btnCamera',      icon: '📷', title: '写真を撮る',      fn: _onCameraBtn   },
      { id: 'btnPoint',       icon: '📍', title: 'ポイントを追加',   fn: _onPointBtn    },
      { id: 'btnPrint',       icon: '🖨️', title: '印刷',            fn: _onPrintBtn    },
      { id: 'btnClearPhotos', icon: '🗑️', title: '写真ピンをクリア', fn: _onClearPhotos },
    ].forEach(b => {
      const btn = L.DomUtil.create('button', 'action-btn', div);
      btn.id    = b.id;
      btn.title = b.title;
      btn.setAttribute('aria-label', b.title);
      btn.textContent = b.icon;
      L.DomEvent
        .on(btn, 'mousedown dblclick touchstart', L.DomEvent.stopPropagation)
        .on(btn, 'click', L.DomEvent.stop)
        .on(btn, 'click', b.fn);
    });
    return div;
  };
  actionControl.addTo(map);
  document.getElementById('btnClearPhotos').style.display = 'none';
})();

/* ─── ジオタグ写真 ─── */
function dmsToDecimal(dms, ref) {
  const [d, m, s] = dms;
  const dec = d[0]/d[1] + m[0]/m[1]/60 + s[0]/s[1]/3600;
  return (ref === 'S' || ref === 'W') ? -dec : dec;
}

function openPhoto(src) {
  const lb = document.getElementById('lightbox');
  document.getElementById('lightboxImg').src = src;
  lb.classList.add('open');
}

document.getElementById('lightbox').addEventListener('click', () => {
  document.getElementById('lightbox').classList.remove('open');
});

let _loadedPhotoMarkers = [];

async function _processPhotoFiles(files) {
  let added = 0, skipped = 0;
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue;
    await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = e => {
        try {
          const exif = piexif.load(e.target.result);
          const gps = exif['GPS'];
          if (!gps || !gps[piexif.GPSIFD.GPSLatitude]) { skipped++; resolve(); return; }
          const lat = dmsToDecimal(gps[piexif.GPSIFD.GPSLatitude],  gps[piexif.GPSIFD.GPSLatitudeRef]);
          const lng = dmsToDecimal(gps[piexif.GPSIFD.GPSLongitude], gps[piexif.GPSIFD.GPSLongitudeRef]);
          const imgURL = URL.createObjectURL(file);
          const marker = L.marker([lat, lng], {
            icon: L.divIcon({ html: '<div style="font-size:22px;margin:-22px 0 0 -11px">🖼️</div>', iconSize: [22, 22], className: '' })
          }).addTo(map).bindPopup(`
            <div style="text-align:center">
              <img src="${imgURL}" class="photo-thumb" onclick="openPhoto('${imgURL}')"><br>
              <div style="font-size:11px;margin-top:4px;color:#666">${file.name}</div>
              <div style="font-size:11px;">${lat.toFixed(6)}, ${lng.toFixed(6)}</div>
            </div>`);
          _loadedPhotoMarkers.push(marker);
          added++;
        } catch(err) { skipped++; }
        resolve();
      };
      reader.readAsDataURL(file);
    });
  }
  if (_loadedPhotoMarkers.length > 0) {
    document.getElementById('btnClearPhotos').style.display = '';
    if (added > 0) {
      const group = L.featureGroup(_loadedPhotoMarkers);
      map.fitBounds(group.getBounds(), { padding: [40, 40] });
    }
  }
  const msg = skipped > 0 ? `${added}枚表示（${skipped}枚は位置情報なし）` : `${added}枚を地図に表示しました`;
  toast(msg, 3000);
}

function _onClearPhotos() {
  _loadedPhotoMarkers.forEach(m => map.removeLayer(m));
  _loadedPhotoMarkers = [];
  document.getElementById('btnClearPhotos').style.display = 'none';
  toast('写真ピンをクリアしました');
}

(function() {
  const mapEl = map.getContainer();
  mapEl.addEventListener('dragover', e => {
    if ([...e.dataTransfer.items].some(i => i.kind === 'file' && i.type.startsWith('image/'))) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  }, true);
  mapEl.addEventListener('drop', async e => {
    // image/tiff は GeoTIFF なので写真として処理しない
    const imgFiles = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/') && !f.name.toLowerCase().match(/\.tiff?$/));
    if (!imgFiles.length) return;
    e.preventDefault();
    e.stopPropagation();
    mapEl.classList.remove('drag-over');
    await _processPhotoFiles(imgFiles);
  }, true);
})();

/* ─── GPS 制御（ボタン押下時に起動）─── */
function _startGPS() {
  if (_watchId !== null || !navigator.geolocation) return;
  _watchId = navigator.geolocation.watchPosition(
    pos => {
      _lastKnownPos = pos;
      window._lastKnownPos = pos;
      const latlng = [pos.coords.latitude, pos.coords.longitude];
      if (!_gpsInitDone) {
        _gpsInitDone = true;
        _lastProgrammaticPan = Date.now();
        map.setView(latlng, Math.max(map.getZoom(), currentLocationZoom), { animate: true });
        const btn = document.getElementById('btnCurrentLoc');
        if (btn) btn.classList.remove('loading');
      } else if (_follow) {
        _lastProgrammaticPan = Date.now();
        map.panTo(latlng, { animate: true, duration: 0.5 });
      }
      if (!currentLocationMarker) {
        currentLocationMarker = L.circleMarker(latlng, {
          radius: 8, color: '#2979ff', fillColor: '#3399ff', fillOpacity: 0.9, weight: 2
        }).addTo(map);
      } else {
        currentLocationMarker.setLatLng(latlng);
      }
      if (currentLocationCircle) map.removeLayer(currentLocationCircle);
      if (pos.coords.accuracy) {
        currentLocationCircle = L.circle(latlng, {
          radius: pos.coords.accuracy, color: '#2979ff', weight: 1, fillColor: '#2979ff', fillOpacity: 0.1
        }).addTo(map);
      }
      if (_trackActive) {
        const seg = _currentSeg();
        if (seg) {
          const acc = pos.coords.accuracy || 999;
          const lat = pos.coords.latitude, lng = pos.coords.longitude;
          const ts  = pos.timestamp;
          const info = document.getElementById('trackInfo');
          const segCount = _trackSegments.length;
          let skip = false;
          /* 精度フィルタ */
          if (acc > GPS_MAX_LOG_ACCURACY) skip = true;
          /* 飛び検出（前回点との速度チェック） */
          if (!skip && _lastTrackPoint) {
            const dt = (ts - _lastTrackPoint.ts) / 1000;
            if (dt > 0 && _latLngDistM(_lastTrackPoint.lat, _lastTrackPoint.lng, lat, lng) / dt > GPS_MAX_JUMP_SPEED) skip = true;
          }
          const wptPart = _waypoints.length ? ` ${_waypoints.length}wpt` : '';
          if (skip) {
            if (info) info.textContent = `🔴 記録中 ${_totalPoints()}点${wptPart}${segCount > 1 ? ' (' + segCount + '区間)' : ''} ⚠️${Math.round(acc)}m`;
          } else {
            seg.push({ lat, lng, ts: new Date(ts).toISOString() });
            _lastTrackPoint = { lat, lng, ts };
            _updateTrackLine();
            _autoSaveSurvey();
            if (info) info.textContent = `🔴 記録中 ${_totalPoints()}点${wptPart}${segCount > 1 ? ' (' + segCount + '区間)' : ''}`;
          }
        }
      }
    },
    () => {
      toast('現在地を取得できませんでした', 3000);
      const btn = document.getElementById('btnCurrentLoc');
      if (btn) btn.classList.remove('loading');
      _watchId = null;
    },
    { enableHighAccuracy: _isMobile, timeout: 30000, maximumAge: 5000 }
  );
}

/* ─── スケールバー ─── */
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);


/* 版数ラベル（右下隅・デバッグ用） */
(function() {
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;bottom:4px;right:6px;font-size:10px;color:#fff;text-shadow:0 0 3px #000,0 0 3px #000;z-index:9999;pointer-events:none;';
  el.textContent = APP_VER;
  document.body.appendChild(el);
})();

/* ─── 印刷機能 ─── */
(function() {
  var _pfLandscape = false;
  var _pfCenter = null;
  var _pfBounds = null;
  var A4_W = 794, A4_H = 1123;

  function _pfUpdateFrame() {
    var box = document.getElementById('printFrameBox');
    var vw = window.innerWidth, vh = window.innerHeight;
    var margin = 36, barH = 70;
    var aw = vw - margin * 2, ah = vh - barH - margin * 2;
    var ratio = 297 / 210;
    var fw, fh;
    if (_pfLandscape) {
      if (aw / ratio <= ah) { fw = aw; fh = fw / ratio; }
      else { fh = ah; fw = fh * ratio; }
    } else {
      if (aw * ratio <= ah) { fw = aw; fh = fw * ratio; }
      else { fh = ah; fw = fh / ratio; }
    }
    box.style.width  = fw + 'px';
    box.style.height = fh + 'px';
    box.style.left   = ((vw - fw) / 2) + 'px';
    box.style.top    = margin + 'px';
  }

  function _buildPrintMeta(title) {
    var now = new Date();
    var pad = function(n) { return String(n).padStart(2, '0'); };
    var dateStr = now.getFullYear() + '/' + pad(now.getMonth() + 1) + '/' + pad(now.getDate()) +
                  ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes());
    var center = map.getCenter();
    var zoom   = map.getZoom();
    document.getElementById('printHeaderMapTitle').textContent = title || '宮城県森林計画図';
    document.getElementById('printHeaderMeta').textContent =
      dateStr + ' | 緯度 ' + center.lat.toFixed(5) + ' 経度 ' + center.lng.toFixed(5) + ' | Zoom ' + zoom;
    var scaleRaw = parseInt(document.getElementById('printScaleInput').value, 10);
    var scaleDom = document.getElementById('printHeaderScale');
    var mapScale = document.getElementById('printMapScale');
    if (scaleRaw > 0) {
      var txt = '縮尺 1/' + scaleRaw.toLocaleString();
      scaleDom.textContent = txt; scaleDom.style.display = '';
      mapScale.textContent = txt; mapScale.style.display = '';
    } else {
      scaleDom.textContent = ''; scaleDom.style.display = 'none';
      mapScale.textContent = ''; mapScale.style.display = 'none';
    }
  }

  window._openPrintFrame = function() {
    _pfLandscape = false;
    _pfCenter = null; _pfBounds = null;
    document.getElementById('printFrameOrient').textContent = '横向き';
    document.getElementById('printFrame').classList.add('show');
    _pfUpdateFrame();
  };

  document.getElementById('printFrameOrient').addEventListener('click', function() {
    _pfLandscape = !_pfLandscape;
    document.getElementById('printFrameOrient').textContent = _pfLandscape ? '縦向き' : '横向き';
    _pfUpdateFrame();
  });

  document.getElementById('printFrameCancel').addEventListener('click', function() {
    document.getElementById('printFrame').classList.remove('show');
  });

  document.getElementById('printFrameNext').addEventListener('click', function() {
    var box   = document.getElementById('printFrameBox');
    var mapEl = map.getContainer();
    var bRect = box.getBoundingClientRect();
    var mRect = mapEl.getBoundingClientRect();
    var tl = map.containerPointToLatLng(L.point(bRect.left - mRect.left, bRect.top    - mRect.top));
    var br = map.containerPointToLatLng(L.point(bRect.right - mRect.left, bRect.bottom - mRect.top));
    _pfBounds = L.latLngBounds(tl, br);
    _pfCenter = _pfBounds.getCenter();
    document.getElementById('printFrame').classList.remove('show');
    document.getElementById('printMapTitle').value   = '';
    document.getElementById('printScaleInput').value = '';
    document.getElementById('printModal').classList.add('show');
    setTimeout(function() { document.getElementById('printMapTitle').focus(); }, 100);
  });

  window.addEventListener('resize', function() {
    if (document.getElementById('printFrame').classList.contains('show')) _pfUpdateFrame();
  });

  document.getElementById('printCancel').addEventListener('click', function() {
    document.getElementById('printModal').classList.remove('show');
  });

  document.getElementById('printOk').addEventListener('click', function() {
    var title = document.getElementById('printMapTitle').value.trim();
    document.getElementById('printModal').classList.remove('show');
    _buildPrintMeta(title);

    var hdr  = document.getElementById('printHeader');
    hdr.style.display = 'flex';
    var hdrH = hdr.offsetHeight;
    hdr.style.display = '';

    document.getElementById('printNorthOnMap').style.top = (hdrH + 6) + 'px';

    var ds = document.getElementById('_pfDynStyle');
    if (!ds) { ds = document.createElement('style'); ds.id = '_pfDynStyle'; document.head.appendChild(ds); }
    ds.textContent = '@media print{#map{top:' + hdrH + 'px !important;height:calc(100vh - ' + hdrH + 'px) !important;}}';

    var s = document.getElementById('_pfOrientStyle');
    if (!s) { s = document.createElement('style'); s.id = '_pfOrientStyle'; document.head.appendChild(s); }
    s.textContent = _pfLandscape ? '@page{size:A4 landscape;}' : '@page{size:A4 portrait;}';

    var origCenter = map.getCenter();
    var origZoom   = map.getZoom();
    var _isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
                 (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

    if (_pfBounds && _pfCenter && !_isIOS) {
      /* ── PC / Android: マップを A4 サイズにリサイズして印刷 ── */
      var paperW = _pfLandscape ? A4_H : A4_W;
      var paperH = (_pfLandscape ? A4_W : A4_H) - hdrH;
      var mapEl  = map.getContainer();
      var origW  = mapEl.style.width;
      var origH  = mapEl.style.height;
      var origSnap = map.options.zoomSnap;
      mapEl.style.width  = paperW + 'px';
      mapEl.style.height = paperH + 'px';
      map.invalidateSize({ animate: false });
      map.options.zoomSnap = 0;
      map.fitBounds(_pfBounds, { animate: false, padding: [0, 0] });
      setTimeout(function() {
        window.print();
        window.addEventListener('afterprint', function() {
          map.options.zoomSnap = origSnap;
          _fitMapToVisualVP();
          map.setView(origCenter, origZoom, { animate: false });
          document.getElementById('printNorthOnMap').style.top = '';
          ds.textContent = '';
        }, { once: true });
      }, 600);

    } else if (_pfBounds && _pfCenter && _isIOS) {
      /* ── iOS: リサイズせず fitBounds → 共有シートから印刷 ── */
      map.options.zoomSnap = 0;
      map.fitBounds(_pfBounds, { animate: false, padding: [0, 0] });

      /* 元の位置に戻るボタン */
      var doneBtn = document.createElement('button');
      doneBtn.textContent = '✓ 完了・地図に戻る';
      doneBtn.style.cssText =
        'position:fixed;bottom:calc(env(safe-area-inset-bottom) + 16px);' +
        'left:50%;transform:translateX(-50%);z-index:99999;' +
        'background:#0066ff;color:#fff;border:none;border-radius:22px;' +
        'padding:13px 26px;font-size:14px;font-weight:bold;font-family:sans-serif;' +
        'box-shadow:0 2px 12px rgba(0,0,0,0.3);white-space:nowrap;';
      document.body.appendChild(doneBtn);
      doneBtn.onclick = function() {
        doneBtn.remove();
        map.options.zoomSnap = map.options.zoomSnap || 1;
        map.setView(origCenter, origZoom, { animate: false });
        document.getElementById('printNorthOnMap').style.top = '';
        ds.textContent = '';
      };
      setTimeout(function() { window.print(); }, 400);

    } else {
      setTimeout(function() { window.print(); }, 80);
    }
  });

  document.getElementById('printMapTitle').addEventListener('keydown', function(e) {
    if (e.key === 'Enter')  document.getElementById('printOk').click();
    if (e.key === 'Escape') document.getElementById('printCancel').click();
  });
})();

/* ─── CRS表示（左下）─── */
const crsControl = L.control({ position: 'bottomleft' });
crsControl.onAdd = function() {
  const div = L.DomUtil.create('div', 'crs-display');
  div.innerHTML = '<span class="crs-label">EPSG:4326</span><span class="crs-coords" id="crsCoords"></span>';
  L.DomEvent.disableClickPropagation(div);
  return div;
};
crsControl.addTo(map);

function _updateCrsCoords(latlng) {
  const el = document.getElementById('crsCoords');
  if (!el) return;
  const lat = latlng.lat.toFixed(5);
  const lng = latlng.lng.toFixed(5);
  el.textContent = `${lat}, ${lng}`;
}

map.on('mousemove', e => _updateCrsCoords(e.latlng));
map.on('move',      () => _updateCrsCoords(map.getCenter()));

map.on('dragstart', () => {
  if (Date.now() - _lastProgrammaticPan < 300) return;
  if (_follow) {
    _follow = false;
    const btn = document.getElementById('btnCurrentLoc');
    if (btn) btn.classList.remove('active');
  }
});

/* ─── bfcache 復元時にマップサイズをリセット ─── */
window.addEventListener('pageshow', function() {
  _fitMapToVisualVP();
});

/* ─── iOS Safari ズームリセット ─── */
(function() {
  // viewport meta を動的に書き換えてズームをリセット
  var mv = document.querySelector('meta[name="viewport"]');
  if (mv) { var c = mv.content; mv.content = ''; mv.content = c; }
  // 横スクロールをリセット
  window.scrollTo(0, 0);
})();

/* ─── ファイルドロップ（PC）─── */
(function() {
  const mapEl = map.getContainer();
  mapEl.addEventListener('dragover', e => { e.preventDefault(); mapEl.classList.add('drag-over'); });
  mapEl.addEventListener('dragleave', e => {
    if (!mapEl.contains(e.relatedTarget)) mapEl.classList.remove('drag-over');
  });
  mapEl.addEventListener('drop', e => {
    e.preventDefault();
    mapEl.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (!file) return;
    const name = file.name.toLowerCase();
    if (name.endsWith('.tif') || name.endsWith('.tiff')) {
      _loadGeoTIFF(file);
    } else if (name.endsWith('.gpx')) {
      _importGPX(file);
    } else if (name.endsWith('.geojson') || name.endsWith('.json')) {
      _loadGeoJSON(file);
    } else if (name.endsWith('.gpkg')) {
      _loadGPKG(file);
    } else if (name.endsWith('.zip')) {
      _expandZipOnMap(file);
    } else {
      toast('対応形式: GeoTIFF / GPX / GeoJSON / GeoPackage / ZIP', 3000);
    }
  });
})();
