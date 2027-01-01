const $=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)]
const icons={
pin:'M15 3l6 6-3 1-5 5v4l-8-8h4l5-5zM9 15l-6 6',
archive:'<path d="M4 10v10h16V10M9 13h6"/><rect x="3" y="4" width="18" height="5" rx="1"/>',
unread:'<path d="M13 5H4v13h16v-6M4 6l8 6 4-3"/><circle cx="19" cy="5" r="3"/>',
more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
questionCircle:'<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4.6 2.5c-1 .6-1.6 1-1.6 2.3M12 17h.01"/>',
bulb:'M9 17v-1.2c0-1.2-.6-1.8-1.4-2.6a6 6 0 1 1 8.8 0c-.8.8-1.4 1.4-1.4 2.6V17ZM9.5 20h5M11 22h2M4 6 2.5 5M20 6l1.5-1',
preview:'<rect x="2.5" y="4" width="19" height="16" rx="2.5"/><path d="M14 4v16M6 9h4M6 13h2"/>',
save:'M5 3h12l4 4v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8 3v6h8V3M7 21v-8h10v8',
pencil:'M14 5l5 5M4 20l5-1L21 7l-5-5L4 14z',
expand:'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7',
collapse:'M20 4l-7 7V5m0 6h6M4 20l7-7v6m0-6H5',
side:'<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>',
new:'M12 4H6Q3 4 3 7V18Q3 21 6 21H17Q20 21 20 18V12M10 14l1-4 8-8 3 3-8 8z',
search:'<circle cx="10.5" cy="10.5" r="7.5"/><path d="M16 16l5 5"/>',
timer:'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0M12 8v4l3 1M5 3 2 6M19 3l3 3',
grid:'<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/><path d="M17.5 2v9M13 6.5h9"/>',
folder:'M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
down:'m6 9 6 6 6-6',right:'m9 6 6 6-6 6',close:'M6 6l12 12M18 6 6 18',
settings:'M9 4l1-2h4l1 2 2 1 3 .1 2 4-2 2v2l2 2-2 4-3 .1-2 1-1 2h-4l-1-2-2-1H4l-2-4 2-2v-2L2 9l2-4h3ZM15.4 12a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 0 1 6.8 0',
palette:'M12 3C.5 3-.5 20 11 21c6 0-1-6 5-6 9 0 6-12-4-12ZM7 11h.5M11 7.5h.5M16 9h.5M7.5 15h.5',
film:'<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m10 9 5 3-5 3zM5 4v16M19 4v16"/>',
plus:'M12 4v16M4 12h16',shield:'M12 2 3.5 6v5c0 5 4 9 8.5 11 4.5-2 8.5-6 8.5-11V6ZM8.5 12l2.5 2.5 5-5',
mic:'M9 5v7a3 3 0 0 0 6 0V5a3 3 0 0 0-6 0M5 11a7 7 0 0 0 14 0M12 18v4',
up:'M12 20V4M5 11l7-7 7 7',monitor:'<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4M8 21h8"/>',
git:'M6 3v13M6 16a2.5 2.5 0 1 1-.01 0M18 8a2.5 2.5 0 1 1 .01 0M6 16q12 0 12-8',
copy:'<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M5 16Q3 16 3 14V5Q3 3 5 3H14Q16 3 16 5"/>',
retry:'M20 10a8 8 0 1 0 0 5M20 4v6h-6',terminal:'M4 5l7 7-7 7M13 19h8',
play:'M6 3v18l14-9z',pause:'M8 5v14M16 5v14',
paperclip:'M21 12.5l-8.4 8.4a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8',
chat:'M4 5h16v11H9l-5 4z',file:'M6 3h8l4 4v14H6zM14 3v5h5',check:'m5 12 5 5 9-10',
winMin:'M5 12h14',winMax:'<rect x="5" y="5" width="14" height="14" rx="2.5"/>',winRestore:'<rect x="4" y="8" width="11" height="11" rx="2"/><path d="M9 8V6a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-2"/>',winClose:'M6 6l12 12M18 6 6 18'
}
icons.folderadd=icons.folder+'M9 13h6M12 10v6'
function svg(name){const d=icons[name];return '<svg viewBox="0 0 24 24" aria-hidden="true">'+(d.startsWith('<')?d:'<path d="'+d+'"/>')+'</svg>'}
all('[data-icon]').forEach(e=>e.innerHTML=svg(e.dataset.icon))
const logo='<img src="../../art/550w.svg" alt="550W">\n'.trim()
const skins=[
 {id:'550w',name:'550W',title:logo,tag:'智能量子计算机  550W [MOSS]',sub:'INTELLIGENT QUANTUM COMPUTER 550W [MOSS]',code:'MOSS',c:['#0C0D10','#1B1D21','#FF655D','#F5F7FA'],radius:9,desc:'机房的炭黑色延伸到侧栏。镜头红只用来提示当前选项和主要操作，连笔字标采用红白双色。',motion:'建议选固定机位，只让红色指示灯缓慢明暗变化。避免高频故障闪烁。',links:[[2935689735,'550W[MOSS]','2560 × 1440'],[2935857202,'550W屏保','3840 × 2160'],[2931779098,'【流浪地球2】 550W-扰动效果','2560 × 1440']]},
 {id:'navigator',name:'领航员',title:'领航员空间站',tag:'NAVIGATOR',sub:'INTERNATIONAL SPACE STATION',code:'NAVIGATOR',c:['#07111E','#10243A','#76DAFF','#F5F7FA'],radius:20,desc:'用深海军蓝衔接地球的暗面，冰蓝色取自大气层边缘。输入框的圆角呼应空间站的环形结构。',motion:'建议选视角稳定的远景，空间站在右上，地球弧线缓慢掠过下沿。',links:[[2903285964,'流浪地球空间站','3840 × 2160']]},
 {id:'ueg',name:'UEG',title:'地球联合政府',tag:'UEG',sub:'UNITED EARTH GOVERNMENT',code:'UEG',c:['#08182B','#152A44','#EDC782','#FFF8E8'],radius:5,desc:'深蓝底色配象牙白标题。用旗帜的金边标记操作，宋体标题和方正边角保留公文的正式感。',motion:'建议用旗面微动或徽记渐显。工坊首条是从联合国到 UEG 的标志变换，构图与旗帜概念图不同。',links:[[3317133270,'联合国—地球联合政府（流浪地球）','1920 × 1080'],[3379257313,'地球联合政府！小苔藓！','3840 × 2160']]}
]
