from PIL import Image, ImageDraw, ImageFont, ImageFilter
from pathlib import Path

S=2; W,H=1100,1260
BG="#F3F1EC"; CARD="#FFFEFB"; SURFACE="#F8F6F1"; BORDER="#E8E3D9"; TEXT="#2D2924"; MUTED="#716A61"; SOFT="#A39B91"
AMBER="#D97706"; AMBER_DARK="#92400E"; TEAL="#0F766E"; SLATE="#475569"
REG=r"C:\Windows\Fonts\msyh.ttc"; BOLD=r"C:\Windows\Fonts\msyhbd.ttc"; SYM=r"C:\Windows\Fonts\seguisym.ttf"
img=Image.new("RGBA",(W*S,H*S),BG); d=ImageDraw.Draw(img)
def sc(v): return int(round(v*S))
def font(size,bold=False): return ImageFont.truetype(BOLD if bold else REG,sc(size))
def rr(box,radius=16,fill=CARD,outline=None,width=1):
    d.rounded_rectangle(tuple(sc(v) for v in box),radius=sc(radius),fill=fill,outline=outline,width=max(1,sc(width)))
def shadow(box,radius=18,dy=5,blur=11,alpha=30):
    layer=Image.new("RGBA",img.size,(0,0,0,0)); ld=ImageDraw.Draw(layer); b=[box[0],box[1]+dy,box[2],box[3]+dy]
    ld.rounded_rectangle(tuple(sc(v) for v in b),radius=sc(radius),fill=(79,60,28,alpha)); layer=layer.filter(ImageFilter.GaussianBlur(sc(blur))); img.alpha_composite(layer); d.__init__(img)
def card(box,radius=20): shadow(box,radius); rr(box,radius,CARD,BORDER)
def text(x,y,value,size=16,color=TEXT,bold=False,anchor="la"): d.text((sc(x),sc(y)),value,font=font(size,bold),fill=color,anchor=anchor)
def symbol(x,y,value,size,color,anchor="mm"): d.text((sc(x),sc(y)),value,font=ImageFont.truetype(SYM,sc(size)),fill=color,anchor=anchor)
def circle(cx,cy,r,fill): d.ellipse((sc(cx-r),sc(cy-r),sc(cx+r),sc(cy+r)),fill=fill)
def line(x1,y1,x2,y2,color=BORDER,width=1): d.line((sc(x1),sc(y1),sc(x2),sc(y2)),fill=color,width=max(1,sc(width)))
def width(value,size,bold=False): return d.textlength(value,font=font(size,bold))/S
def zone_header(x,y,label,color): circle(x+5,y+12,4.5,color); text(x+21,y,label,16,color,True)

# Header: compact brand mark, title + version + one-line intro, top-right language pill.
rr((64,46,112,94),14,"#D97706"); symbol(88,70,"↻",31,"#FFFFFF")
text(128,40,"SnapVault Sync",34,TEXT,True)
rr((406,52,553,80),14,"#FFF0D6",None); text(479.5,66,"v0.1.19 · Alpha",12,AMBER_DARK,True,"mm")
text(129,89,"一款基于 Obsidian 的同步插件，具有端到端加密、高效同步、多端支持、配置简单的特点。",15,MUTED)
rr((806,43,1036,98),27,CARD,BORDER); text(826,64,"界面语言",12,MUTED)
rr((893,54,1022,88),17,"#F8F6F1",BORDER); text(906,70,"跟随 Obsidian",13,TEXT); symbol(1003,71,"⌄",14,MUTED)

# Status: open layout inside one soft card, no nested heavy box.
card((64,146,1036,336),20); zone_header(86,165,"状态区域",TEAL)
rr((88,199,92,304),2,"#10B981","#10B981"); circle(141,239,23,"#E7F5EF"); symbol(141,239,"↻",28,TEAL)
text(183,199,"同步库已连接",24,TEXT,True); text(183,237,"已经准备好，开始同步以保护最新笔记。",14,MUTED)
text(183,270,"上次成功：2026-12-26 00:48:12",13,MUTED); circle(466,280,1.5,"#B8B0A4"); text(481,270,"本机：ThinkPad（本机）",13,MUTED)
text(183,296,"目标：my-bucket / snapvault-sync",13,MUTED)
rr((870,207,994,232),13,"#E8F4EF","#CBE5D9"); text(932,219,"端到端加密",12,"#166534",True,"mm")

# Actions: one compact surface; strategy block left, primary action column right.
card((64,354,1036,614),20); zone_header(86,373,"操作区域",AMBER)
rr((88,407,1012,582),15,SURFACE,None)
text(111,438,"同步策略",16,TEXT,True); rr((201,420,464,466),11,CARD,"#D7C6AE",1.2); text(220,443,"双向同步（推荐）",15,AMBER_DARK,True); symbol(440,444,"⌄",17,MUTED)
# One subtle vertical rule separates the action from the strategy content.
line(894,430,894,554,"#E9E2D6")
# Selected strategy gets bold amber and a very light amber wash; the other two stay quiet.
items=[("双向同步","任何一端的更改都会同步到其他设备上。",True),("本地覆盖云端","以本地文件为准覆盖云端；云端有而本地没有的文件会被删除。",False),("云端覆盖本地","以云端文件为准覆盖本地；本地有而云端没有的文件会被删除。",False)]
y=491
for title,body,selected in items:
    if selected:
        body_w=width(title+"：",13,True)+width(body,13,True)+2; rr((105,y-5,105+body_w+30,y+22),8,"#FFF1D8",None)
    circle(119,y+9,2.8 if selected else 2.2,AMBER if selected else "#ADA59B")
    color=AMBER_DARK if selected else MUTED
    text(133,y,title+"：",13,color,selected); text(133+width(title+"：",13,selected)+1,y,body,13,color,selected)
    y+=29
# Square primary action, with outside hint centred below it.
rr((920,429,1002,513),19,"#D97706","#C87609",1)
text(961,453,"立即",18,"#FFFFFF",True,"mm"); text(961,480,"同步",18,"#FFFFFF",True,"mm")
text(961,530,"端到端加密",11,"#8A6A3D",False,"mm"); text(961,547,"安全同步",11,"#8A6A3D",False,"mm")

# Configuration: quiet rows, text-link actions instead of a wall of bordered buttons.
card((64,632,1036,1190),20); zone_header(86,651,"配置区域",SLATE)
text(110,698,"每次同步前确认",15,TEXT,True); rr((954,686,1006,713),14,"#D97706","#D97706"); circle(992,699,9,"#FFFFFF")
line(108,732,994,732,"#EEE9DF")
rows=[("恢复区","查看已覆盖或删除的旧版本，保留 7 天"),("同步历史","最近成功、失败和取消记录"),("冲突中心","比较并处理同步冲突副本"),("清理缓存","移除未被当前同步状态引用的密文对象")]
y=750
for name,desc in rows:
    text(112,y,name,15,TEXT,True); text(248,y+1,desc,13,MUTED); text(978,y+1,"打开",13,"#7A6A55",False,"ra"); symbol(996,y+10,"›",15,"#A09687")
    line(108,y+37,994,y+37,"#F0ECE4"); y+=47

# Devices: one quiet list surface, two-line rows, clear amber add button.
text(111,958,"已加入设备",16,TEXT,True); rr((871,943,1000,981),11,"#D97706","#D97706"); text(935.5,962,"＋ 添加同步设备",12,"#FFFFFF",True,"mm")
rr((104,997,998,1151),15,CARD,BORDER)
rr((105,1007,109,1063),2,"#D97706",None)
text(128,1011,"ThinkPad（本机）",15,TEXT,True); text(970,1013,"最后同步：2026-12-26 00:48:12",12,AMBER_DARK,True,"ra"); text(128,1041,"加入时间：2026-12-25 23:41:07",12,MUTED)
line(122,1078,980,1078,"#EFEAE1")
text(128,1089,"办公室电脑",15,TEXT,True); text(970,1091,"最后同步：2026-12-26 00:41:36",12,MUTED,False,"ra"); text(128,1119,"加入时间：2026-12-24 18:22:10",12,MUTED)
rr((931,1111,981,1136),8,"#FFFBFB","#E7CDCD"); text(956,1124,"下线",12,"#B65D5D",False,"mm")

text(64,1222,"界面原型 v4 · 统一间距与柔和层次 · 策略说明只保留三行小字 · 当前策略加粗并带轻琥珀底色",12,SOFT)
out=Path(__file__).with_name("0.1.19-main-ui-prototype-v4.png"); img.convert("RGB").resize((W,H),Image.Resampling.LANCZOS).save(out,quality=95); print(out)
