import sys
from preview import *
t2=tex.copy(); t2[...,3]=np.where(tex.max(-1)>0,255,0); o=Image.new('RGB',(1500,1500))
for i,(k,ph,a) in enumerate((('stand',0,0),('stand',0,-38),('stand',0,-90),('stand',0,180),('run',.8,-38),('run',2.4,-90))): o.paste(render_model(cubes,t2,B,pose=pose(k,ph),yaw=a,pitch=-5,size=(500,750),scale=20,cy_frac=.99,bg=(206,222,236)),(i%3*500,i//3*750))
o.save(sys.argv[1])
o=Image.new('RGB',(1300,750))
for i,a in enumerate((-90,-40)): o.paste(render_model(cubes,t2,B,pose=pose('run',2.4),yaw=a,pitch=-5,size=(650,750),scale=34,cy_frac=1.35,bg=(206,222,236)),(i*650,0))
o.save(sys.argv[2])
