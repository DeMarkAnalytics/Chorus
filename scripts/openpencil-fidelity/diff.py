import json,sys
from PIL import Image
import numpy as np
jobs=json.load(open('/tmp/homer-fid-out/jobs.json'))
out=[]
for j in jobs:
    n=j['name']
    t=Image.open(f'/tmp/homer-fid-work/{n}-thumb.png').convert('RGBA')
    bg=j['bg']; bgc=tuple(int(round(bg[k]*255)) for k in 'rgb')+(255,)
    base=Image.new('RGBA',t.size,bgc); t=Image.alpha_composite(base,t).convert('RGB')
    o=Image.open(f'/tmp/homer-fid-out/{n}-op.png').convert('RGB').resize(t.size,Image.LANCZOS)
    a=np.asarray(t).astype(int); b=np.asarray(o).astype(int)
    d=np.abs(a-b).max(axis=2)
    mae=np.abs(a-b).mean()
    pct=(d>32).mean()*100
    # blur-tolerant: compare 4x downsampled
    def ds(im): return np.asarray(im.resize((max(1,t.size[0]//4),max(1,t.size[1]//4)),Image.BOX)).astype(int)
    d4=np.abs(ds(t)-ds(o)).max(axis=2); pct4=(d4>32).mean()*100
    heat=np.zeros(a.shape,dtype=np.uint8); heat[...,0]=np.clip(d*3,0,255); heat[...,1]=(255-np.clip(d*3,0,255))//4
    H=t.size[1]; sc=max(1,int(round(600/max(t.size))))
    tiles=[t,o,Image.fromarray(heat)]
    tiles=[x.resize((x.size[0]*sc,x.size[1]*sc),Image.NEAREST) if sc>1 else x for x in tiles]
    W=sum(x.size[0] for x in tiles)+20; m=Image.new('RGB',(W,tiles[0].size[1]),(255,0,255)); x0=0
    for x in tiles: m.paste(x,(x0,0)); x0+=x.size[0]+10
    m.save(f'/tmp/homer-fid-out/{n}-montage.png')
    out.append(dict(name=n,thumb=list(t.size),mae=round(mae,2),pct_pixels_diff_gt32=round(pct,2),pct_blocks4_diff_gt32=round(pct4,2)))
    print(out[-1])
json.dump(out,open('/tmp/homer-fid-out/diff-fig.json','w'),indent=1)
