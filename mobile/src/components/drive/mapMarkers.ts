// Leaflet を使う各 WebView に同じ SVG を埋め込む。スクリプトは固定の図形だけを含み、
// スポット名や写真枚数は描画時に DOM の textContent へ渡す。
export const spotColors = { conv: '#0873bc', gas: '#08815c', sapa: '#7048cb', other: '#b66510' };

const paths = {
  'コンビニ': 'M3 10l2-6h14l2 6a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0M5 13v7h14v-7M10 20v-5h4v5',
  'ガソリンスタンド': 'M3 21h12M5 21V4h9v17M5 11h9m0 2h1.5c4 0 0 6 3.5 6 1 0 2-.6 2-2V8l-3-3m3 6a3 3 0 0 1-3-3',
  'SA/PA': 'M4 20L8 4m8 0 4 16M12 5v2m0 4v2m0 4v3',
  '駐車場': 'M8 21V4h6a5 5 0 0 1 0 10H8',
  'カフェ': 'M3 9h14v5a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5zM17 10h1a3 3 0 0 1 0 6h-1M7 3v2m5-2v2',
  'グルメ': 'M4 3v6a3 3 0 0 0 6 0V3M7 3v18M19 21V3q-5 3-5 11h5',
  '公園': 'M12 3L5 11h3l-5 6h18l-5-6h3zM12 17v4',
  '観光': 'M2 19l7-12 4 7 3-5 6 10zM15 5a1.6 1.6 0 1 0 3.2 0 1.6 1.6 0 1 0-3.2 0',
  'ショッピング': 'M5 8h14l1 13H4zM9 10V6a3 3 0 0 1 6 0v4',
  'その他': 'M12 3l3 6 6 .9-4.5 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3L3 9.9 9 9z',
  start: 'M7 4l13 8-13 8z',
  finish: 'M5 21V4h15l-3 5 3 5H5',
  stop: 'M12 5v14M5 12h14',
  photo: 'M3 8h4l2-3h6l2 3h4v12H3zM8.5 14a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0',
  here: 'M12 2v4m0 12v4M2 12h4m12 0h4M5 12a7 7 0 1 0 14 0 7 7 0 1 0-14 0M11 12h2',
};

export const markerStyle = `
  .palo-pin{display:grid;place-items:center;filter:drop-shadow(0 2px 3px #0006)}
  .palo-pin>svg{display:block;overflow:visible}
  .palo-pin>span{position:absolute;white-space:nowrap;pointer-events:none;font:600 10px/15px sans-serif}
  .palo-label{top:31px;left:50%;transform:translateX(-50%);max-width:92px;overflow:hidden;
    text-overflow:ellipsis;padding:0 5px;color:var(--pin-fg);background:var(--pin-bg);border-radius:5px}
  .palo-count{top:-4px;right:-5px;border-radius:7px;background:#202732;color:white;padding:0 4px}
`;

export const markerScript = `
  const pinPaths=${JSON.stringify(paths)};
  const pinColors=${JSON.stringify(spotColors)};
  function pinTheme(bg,fg,accent){
    const style=document.documentElement.style;
    style.setProperty('--pin-bg',bg);style.setProperty('--pin-fg',fg);style.setProperty('--pin-accent',accent);
  }
  function pin(kind,category,label,count){
    const isSpot=kind==='spot';
    const glyph=isSpot && Object.prototype.hasOwnProperty.call(pinPaths,category) && !/^[a-z]+$/.test(category)
      ? category : isSpot ? 'その他' : kind;
    const group={'コンビニ':'conv','ガソリンスタンド':'gas','SA/PA':'sapa'}[glyph] || 'other';
    const fill=isSpot?pinColors[group]:({start:'#087d60',finish:'#ba354c',photo:'#36415d',stop:'#d96009',here:'#1762c2'})[kind];
    const node=document.createElement('div');
    node.className='palo-pin';
    const shape=kind==='stop'
      ? '<rect x="5" y="5" width="22" height="22" rx="6" transform="rotate(45 16 16)"/>'
      : isSpot || kind==='here' ? '<circle cx="16" cy="16" r="14"/>'
      : '<rect x="2" y="2" width="28" height="28" rx="9"/>';
    const body=kind==='cursor'
      ? '<path d="M16 1L30 29L16 23L2 29Z" stroke="var(--pin-bg)" stroke-width="3" stroke-linejoin="round" fill="var(--pin-accent)"/>'
      : '<g fill="'+fill+'" stroke="white" stroke-width="2">'+shape+'</g>'+
        '<path transform="translate(6.4 6.4) scale(.8)" d="'+pinPaths[glyph]+'" stroke="white" stroke-linejoin="round" stroke-linecap="round" stroke-width="2.4" fill="'+(kind==='start'?'white':'none')+'"/>';
    node.innerHTML='<svg width="32" height="32" viewBox="0 0 32 32">'+body+'</svg>';
    if(label || count>1){
      const caption=document.createElement('span');
      caption.className=label?'palo-label':'palo-count';
      caption.textContent=label || String(count);
      node.appendChild(caption);
    }
    return L.divIcon({html:node,iconSize:[32,32],iconAnchor:[16,16],popupAnchor:[0,-15],className:''});
  }
  // 短距離の測位の揺れで進行方向が変わらないよう、約5m以上離れた点まで戻る。
  function pointAlong(marker,coords){
    const arrow=marker.getElement()?.querySelector('svg');
    if(!arrow || coords.length<2)return;
    const [y,x]=coords[coords.length-1];
    for(let i=coords.length-2;i>=0;i--){
      const dy=y-coords[i][0], dx=(x-coords[i][1])*Math.cos(y*Math.PI/180);
      if(dx*dx+dy*dy<2e-9)continue;
      arrow.style.transform='rotate('+Math.atan2(dx,dy)+'rad)';
      return;
    }
  }
`;
