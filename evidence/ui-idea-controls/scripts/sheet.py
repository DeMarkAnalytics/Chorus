import sys
from PIL import Image
out, cols, maxside, *names = sys.argv[1:]
cols=int(cols); maxside=int(maxside)
ims=[Image.open(f"out/{n}.png").convert("RGB") for n in names]
pad=24
w=max(i.width for i in ims)
rows=[ims[k:k+cols] for k in range(0,len(ims),cols)]
H=sum(max(i.height for i in r)+pad for r in rows)+pad
sheet=Image.new("RGB",(cols*(w+pad)+pad,H),"#7a7a7a")
y=pad
for r in rows:
    for k,i in enumerate(r): sheet.paste(i,(pad+k*(w+pad),y))
    y+=max(i.height for i in r)+pad
sheet.thumbnail((maxside,maxside)); sheet.save(out); print(out,sheet.size)
