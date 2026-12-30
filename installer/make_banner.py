"""Render the HELIOS welcome panel for NSIS. Optional authoring tool using Pillow.

The installer reads the checked-in wafer.bmp directly. The wordmark follows
web/brand/helios-wordmark.svg. The die field is an illustration, not mask data.
"""
from math import exp, hypot, pi, sin, cos
from pathlib import Path
from PIL import Image, ImageDraw

W, H, AA = 164, 314, 6
S = AA
panel = Image.new('RGB', (W * S, H * S))
draw = ImageDraw.Draw(panel)

def pt(p):
    return tuple(round(v * S) for v in p)

def line(points, ink, weight=1):
    draw.line([pt(p) for p in points], ink, max(1, round(weight*S)), joint='curve')

def rect(box, fill, outline=None, weight=.6):
    draw.rectangle(pt(box), fill, outline, max(1, round(weight*S)))

def circle(x, y, r, fill, outline=None, weight=.7):
    draw.ellipse(pt((x-r, y-r, x+r, y+r)), fill, outline, max(1,round(weight*S)))

def arc(x, y, r, a, b, ink, weight=.65):
    draw.arc(pt((x-r,y-r,x+r,y+r)), a,b,ink,max(1,round(weight*S)))

def wordmark(x,y,k):
    white = '#dff9ff'
    mint = '#64e8d6'
    def pos(px,py):
        return x+(px-222)*k, y+(py-48)*k
    for a,b,c,d,tint in [(18,16,28.5,80,white),(67.5,16,78,80,white),
        (31.5,43.5,64.5,52.5,mint),(100,16,110.5,80,white),(106,16,150,26,white),
        (106,70,150,80,white),(114.5,43.5,146,52.5,mint),(172,16,182.5,80,white),
        (180,70,218,80,white),(237,16,247.5,44,white),(237,52,247.5,80,white),
        (237,45.8,247.5,50.2,mint)]:
        rect((*pos(a,b),*pos(c,d)),tint)
    circle(*pos(48,48),k*3.1,'#ff5e52')
    arc(*pos(306,48),k*32.7,111,429,white,k*10.5)
    line([pos(292,72.75),pos(320,72.75)],white,k*10.5)
    line([pos(293.5,78),pos(318.5,78)],'#2dd4bf',k*3.2)
    for p,q,h in [(382,418,21.25),(382,404,48),(368,404,74.75)]:
        line([pos(p,h),pos(q,h)],white,k*10.5)
    for cx,cy,start in [(382,34.625,90),(404,61.375,-90)]:
        arc(*pos(cx,cy),k*18.5,start,start+180,white,k*10.5)

def background():
    for y in range(H):
        for x in range(W):
            halo=exp(-((x-137)**2+(y-115)**2)/9900)
            light=exp(-((x-15)**2+(y-267)**2)/4400)
            rgb=(int(8+4*halo+4*light),int(18+27*halo+15*light),int(34+28*halo+19*light))
            rect((x,y,x+1,y+1),rgb)
    for y in range(5,H,10):
        for x in range(2,W,10):
            if not (18<y<67):
                circle(x,y,.5,'#295069')
    for k in range(4):
        x, y = 106+k*8, 287+k*6
        ink = ['#1d6780','#1e8596','#4ad6c7','#1e7989'][k]
        r=17
        line([(-1,y),(x-r,y)],ink,.7)
        arc(x-r,y+r,r,270,360,ink,.7)
        line([(x,y+r),(x,316)],ink,.7)
        circle(15+k*14,y,1.35,'#4ad6c7' if k!=2 else '#ffd479')
    for k in range(3):
        x,y=127+k*7,75-k*7
        ink=['#288996','#51dbca','#307a90'][k]
        line([(x,0),(x,9+k*5)],ink,.8)
        circle(x,9+k*5,1.3,ink)
        line([(11+k*7,y),(11+k*7,y-7)],ink,.75)

def wafer():
    x,y,r=82,164,69
    def polar(d,t):
        return x+d*cos(t*pi/180),y+d*sin(t*pi/180)
    for t in range(0,360,5):
        a=73.8
        line([polar(a,t),polar(a+(4 if t%45==0 else 2 if t%15==0 else 1.2),t)],
             '#65adaf' if not t%15 else '#355c72',.62)
    for a,b in [(210,255),(290,314),(60,88),(112,147)]:
        arc(x,y,80,a,b,'#4a8c9d',.65)
    for a in range(0,360,90):
        line([polar(72,a),polar(83,a)],'#76b9c8',.7)
    # Plane cut of a circular wafer with a primary flat.
    draw.polygon([pt(polar(r,116+i*308/400)) for i in range(401)],fill='#0a2036',outline='#a8dae4',width=S)
    line([polar(r,64),polar(r,116)],'#6fe9d2',1.4)
    for t in range(116,424,6):
        arc(x,y,r-4,t,t+3.4,'#82aebd',.52)
    pitch=9.25
    palette=[('#113857','#458fd1'),('#0e4b56','#28c6b7'),('#173e5d','#4eafcd'),
             ('#254368','#91addf'),('#124054','#2eb3b0'),('#36405b','#a384bf')]
    for col in range(-6,7):
        for row in range(-6,7):
            u=x+pitch*col; v=y+pitch*row
            if hypot(abs(u-x)+4,abs(v-y)+4)>r-5.9 or v-y+4>56:continue
            hot=(col,row)==(2,-1)
            fill,stroke=palette[(col*7+row//3)%6]
            if hot:fill,stroke='#74442d','#ffcf76'
            rect((u-4,v-4,u+4,v+4),fill,stroke,.54)
            if (col+row)%4==1:
                for dx in (-1.6,1.6):
                    circle(u+dx,v,1.22,None,stroke,.45)
                line([(u-2.85,v-1.85),(u+2.85,v-1.85)],stroke,.45)
            elif (col+row)%4==2:
                for n in [-1.6,0,1.6]:
                    line([(u-2.3,v+n),(u+2.2,v+n)],stroke,.5)
            else:
                line([(u-2.8,v+1.7),(u,v-1.35),(u+2.8,v+1.7)],stroke,.63)
    a,b=x+2*pitch,y-pitch
    for s in (-1,1):
        for t in (-1,1):
            line([(a+s*3,b+t*6),(a+s*6,b+t*6),(a+s*6,b+t*3)],'#ffdb80',1.2)
    for yy in (257.5,270.5):
        line([(2,yy),(162,yy)],'#307190',.85)
    for xx in (74.8,89.2):
        circle(xx,264,5.15,None,'#70efdb',1.25)
    circle(38,257.5,1.65,'#ffcc71')
    circle(126,270.5,1.65,'#70efdb')

if __name__=='__main__':
    background()
    wordmark(82,44,.305)
    wafer()
    panel.resize((W,H),Image.Resampling.LANCZOS).save(Path(__file__).with_name('wafer.bmp'))
