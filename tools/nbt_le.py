# Minimal little-endian NBT (Bedrock level.dat) reader/writer.
import struct, sys, json
def r(fmt, b, o): v = struct.unpack_from('<'+fmt, b, o); return v[0], o+struct.calcsize('<'+fmt)
def rstr(b,o): n,o=r('H',b,o); return b[o:o+n].decode('utf-8','replace'), o+n
def rpay(t,b,o):
    if t==1: return r('b',b,o)
    if t==2: return r('h',b,o)
    if t==3: return r('i',b,o)
    if t==4: return r('q',b,o)
    if t==5: return r('f',b,o)
    if t==6: return r('d',b,o)
    if t==7:
        n,o=r('i',b,o); return list(b[o:o+n]), o+n
    if t==8: return rstr(b,o)
    if t==9:
        et,o=r('b',b,o); n,o=r('i',b,o); out=[]
        for _ in range(n): v,o=rpay(et,b,o); out.append(v)
        return ('list',et,out), o
    if t==10:
        d={}
        while True:
            tt,o=r('b',b,o)
            if tt==0: break
            name,o=rstr(b,o); v,o=rpay(tt,b,o); d[name]=(tt,v)
        return d,o
    if t==11:
        n,o=r('i',b,o); return list(struct.unpack_from('<%di'%n,b,o)), o+4*n
    if t==12:
        n,o=r('i',b,o); return list(struct.unpack_from('<%dq'%n,b,o)), o+8*n
    raise ValueError(t)
def wstr(s): e=s.encode(); return struct.pack('<H',len(e))+e
def wpay(t,v):
    if t==1: return struct.pack('<b',v)
    if t==2: return struct.pack('<h',v)
    if t==3: return struct.pack('<i',v)
    if t==4: return struct.pack('<q',v)
    if t==5: return struct.pack('<f',v)
    if t==6: return struct.pack('<d',v)
    if t==7: return struct.pack('<i',len(v))+bytes(x&255 for x in v)
    if t==8: return wstr(v)
    if t==9:
        _,et,items=v; return struct.pack('<bi',et,len(items))+b''.join(wpay(et,x) for x in items)
    if t==10:
        return b''.join(struct.pack('<b',tt)+wstr(k)+wpay(tt,vv) for k,(tt,vv) in v.items())+b'\x00'
    if t==11: return struct.pack('<i',len(v))+struct.pack('<%di'%len(v),*v)
    if t==12: return struct.pack('<i',len(v))+struct.pack('<%dq'%len(v),*v)
def load(path):
    b=open(path,'rb').read(); ver,ln=struct.unpack_from('<ii',b,0); o=8
    t,o=r('b',b,o); name,o=rstr(b,o); root,o=rpay(t,b,o); return ver,name,root
def save(path,ver,name,root):
    body=struct.pack('<b',10)+wstr(name)+wpay(10,root)
    open(path,'wb').write(struct.pack('<ii',ver,len(body))+body)
if __name__=='__main__':
    path=sys.argv[1]; ver,name,root=load(path)
    exp=root.get('experiments',(10,{}))[1]
    print('before experiments:', {k:v[1] for k,v in exp.items()})
    exp['gametest']=(1,1)
    exp['experiments_ever_used']=(1,1)
    exp['saved_with_toggled_experiments']=(1,1)
    for extra in sys.argv[2:]:  # more experiments for this world, e.g. upcoming_creator_features
        if extra.strip(): exp[extra.strip()]=(1,1)
    root['experiments']=(10,exp)
    root['commandsEnabled']=(1,1)
    save(path,ver,name,root)
    ver,name,root=load(path)
    print('after experiments:', {k:v[1] for k,v in root['experiments'][1].items()}, 'commandsEnabled', root.get('commandsEnabled'))
