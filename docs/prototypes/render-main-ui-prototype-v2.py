from PIL import Image, ImageDraw, ImageFont
from pathlib import Path

S = 2; W, H = 1100, 1460
BG="#F4F2EE"; CARD="#FCFBF8"; SURFACE="#F7F5F0"; BORDER="#E1DDD4"; TEXT="#2E2925"; MUTED="#716A61"; SOFT="#9A9288"
AMBER="#D97706"; AMBER_DARK="#92400E"; TEAL="#0F766E"; SLATE="#475569"
REG=r"C:\Windows\Fonts\msyh.ttc"; BOLD=r"C:\Windows\Fonts\msyhbd.ttc"; SYM=r"C:\Windows\Fonts\seguisym.ttf"
img=Image.new("RGB",(W*S,H*S),BG); d=ImageDraw.Draw(img)
def sc(v): return int(round(v*S))
def font(size,bold=False): return ImageFont.truetype(BOLD if bold else REG,sc(size))
def rr(box,radius=16,fill=CARD,outline=BORDER,width=1): d.rounded_rectangle(tuple(sc(v) for v in box),radius=sc(radius),fill=fill,outline=outline,width=max(1,sc(width)))
def text(x,y,value,size=16,color=TEXT,bold=False,anchor="la"): d.text((sc(x),sc(y)),value,font=font(size,bold),fill=color,anchor=anchor)
def symbol(x,y,value,size,color,anchor="mm"): d.text((sc(x),sc(y)),value,font=ImageFont.truetype(SYM,sc(size)),fill=color,anchor=anchor)
def line(x1,y1,x2,y2,color=BORDER,width=1): d.line((sc(x1),sc(y1),sc(x2),sc(y2)),fill=color,width=max(1,sc(width)))
def circle(cx,cy,r,fill): d.ellipse((sc(cx-r),sc(cy-r),sc(cx+r),sc(cy+r)),fill=fill)
def width(value,size,bold=False): return d.textlength(value,font=font(size,bold))/S
def wrap(value,size,maxw,bold=False):
    lines=[]; cur=""
    for ch in value:
        if cur and width(cur+ch,size,bold)>maxw: lines.append(cur); cur=ch
        else: cur+=ch
    if cur: lines.append(cur)
    return lines
def paragraph(x,y,value,size,color,maxw,bold=False,line_h=None):
    lh=line_h or size*1.65; count=0
    for item in wrap(value,size,maxw,bold): text(x,y+count*lh,item,size,color,bold); count+=1
def zone_header(x,y,label,color): circle(x+6,y+13,5,color); text(x+23,y,label,17,color,True)

# Overview: brand on the left, language selector top-right like SnapVault Backup.
text(62,38,"SnapVault Sync",36,TEXT,True)
text(64,91,"v0.1.19 · Alpha",13,AMBER_DARK,True)
rr((796,43,1014,98),12,CARD,BORDER)
text(812,63,"界面语言",12,MUTED)
rr((875,55,1003,88),8,CARD,"#D9D3C9")
text(886,71,"跟随 Obsidian",13,TEXT); symbol(983,72,"⌄",14,MUTED)
text(62,121,"一款基于 Obsidian 的同步插件，具有端到端加密、高效同步、多端支持、配置简单的特点。",16,MUTED)

# Status.
rr((62,168,1038,388),18); zone_header(82,188,"状态区域",TEAL)
rr((84,225,1016,368),13,"#F8F7F3",BORDER); rr((96,243,100,350),2,"#10B981","#10B981")
circle(147,287,25,"#E6F4EF"); symbol(147,287,"↻",31,TEAL)
text(192,247,"同步库已连接",25,TEXT,True); text(192,287,"已经准备好，开始同步以保护最新笔记。",15,MUTED)
text(192,322,"上次成功：2026-12-26 00:48:12",13,MUTED); text(477,322,"本机：ThinkPad（本机）",13,MUTED)
text(192,345,"目标：my-bucket / snapvault-sync",13,MUTED)
rr((868,313,994,338),12,"#E8F4EF","#CBE5D9"); text(931,325,"端到端加密",12,"#166534",False,"mm")

# Actions: one bordered row holds strategy selector, selected-strategy detail, and square Sync now.
rr((62,406,1038,743),18); zone_header(82,426,"操作区域",AMBER)
rr((84,464,1016,724),13,SURFACE)
text(104,513,"同步策略",17,TEXT,True)
rr((198,486,452,532),9,CARD,"#D7C6AE",1.2); text(215,509,"双向同步（推荐）",15,AMBER_DARK,True); symbol(424,510,"⌄",17,MUTED)
text(482,483,"双向同步",15,AMBER_DARK,True); text(567,486,"任何一端的更改都会同步到其他设备上。",14,TEXT)
paragraph(482,509,"只有一端新增或修改文件时，会自动上传或下载。两端同时修改同一个文件时，不会擅自覆盖，而是保留两份并交给冲突中心处理。删除也会在确认预检后同步。",13,MUTED,414,line_h=21)
# Compact primary action group on the right of the same row.
rr((918,481,1000,567),17,"#D97706","#D97706"); text(959,511,"立即",18,"#FFFFFF",True,"mm"); text(959,538,"同步",18,"#FFFFFF",True,"mm")
text(959,582,"端到端加密 · 安全同步",10,"#8A6A3D",False,"mm")
line(104,598,996,598)
items=[("双向同步","任何一端的更改都会同步到其他设备上。",True),("本地覆盖云端","以本地文件为准覆盖云端；云端有而本地没有的文件会被删除。",False),("云端覆盖本地","以云端文件为准覆盖本地；本地有而云端没有的文件会被删除。",False)]
y=614
for title,body,selected in items:
    circle(108,y+10,2.5,AMBER if selected else SOFT); text(121,y,title+"：",13,AMBER_DARK if selected else MUTED,True); text(121+width(title+"：",13,True)+2,y,body,13,"#5F554A" if selected else MUTED); y+=27

# Configuration.
rr((62,761,1038,1378),18); zone_header(82,781,"配置区域",SLATE)
text(101,829,"每次同步前确认",15,TEXT,True); rr((960,824,1010,850),13,"#D97706","#D97706"); circle(997,837,9,"#FFFFFF"); line(100,868,1000,868)
settings=[("恢复区","查看已覆盖或删除的旧版本，保留 7 天"),("同步历史","最近成功、失败和取消记录"),("冲突中心","比较并处理同步冲突副本"),("清理缓存","移除未被当前同步状态引用的密文对象")]
y=886
for name,desc in settings:
    text(102,y,name,15,TEXT,True); text(230,y+1,desc,13,MUTED); rr((941,y-5,1001,y+27),8,SURFACE,BORDER); text(971,y+11,"打开",12,MUTED,False,"mm"); line(100,y+40,1000,y+40,"#EEEBE5"); y+=50
text(102,1102,"已加入设备",16,TEXT,True); rr((883,1090,1002,1126),9,AMBER,AMBER); text(942,1108,"＋ 添加同步设备",12,"#FFFFFF",True,"mm")
rr((100,1143,1000,1212),11,CARD,BORDER); rr((100,1149,104,1206),2,AMBER,AMBER)
text(121,1156,"ThinkPad（本机）",15,TEXT,True); text(964,1158,"最后同步：2026-12-26 00:48:12",12,AMBER_DARK,False,"ra"); text(121,1185,"加入时间：2026-12-25 23:41:07",12,MUTED)
rr((100,1223,1000,1292),11,CARD,BORDER); text(121,1236,"办公室电脑",15,TEXT,True); text(964,1238,"最后同步：2026-12-26 00:41:36",12,MUTED,False,"ra"); text(121,1265,"加入时间：2026-12-24 18:22:10",12,MUTED)
rr((930,1257,980,1283),7,CARD,"#E3B8B8"); text(955,1270,"下线",12,"#B45353",False,"mm")
text(62,1410,"界面原型 v2 · 右上角语言选择 · 策略选择与立即同步同一个框同一行 · 更简洁的中性内容面",12,SOFT)
out=Path(__file__).with_name("0.1.19-main-ui-prototype-v2.png"); img.resize((W,H),Image.Resampling.LANCZOS).save(out,quality=95); print(out)
