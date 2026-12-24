/* Owned freestanding prototype. No CPU, timing, device or full-board claim. */
typedef unsigned int u32;
typedef unsigned char u8;
_Static_assert(sizeof(u32)==4,"32-bit index required");
static u8 arena[2*1024*1024] __attribute__((aligned(16)));
#define OWNED_U32_LIMIT (sizeof(arena)/sizeof(u32))
#define OWNED_OPERATION_LIMIT (sizeof(arena)/(32u*sizeof(u32)))
extern u32 incremental_work[12];
extern u32 producer_work[18];
#define PRODUCER_FULL_SCAN 8
#define PRODUCER_COUNT 9
u8 *arena_ptr(void){return arena;}
u32 arena_capacity(void){return sizeof(arena);}
u32 owned_kernel_version(void){return 1;}

/* Caller supplies disjoint, in-bounds arena arrays. Validate the whole image
 * before touching any output, including codes on unconnected driver records.
 * Return 1 for malformed offsets/IDs and 2 for a non-four-state driver code. */
static u32 validate_nets(u32 nets,u32 drivers,const u32 *offsets,const u32 *ids,const u8 *levels) {
    if(offsets[0]!=0||offsets[nets]!=drivers)return 1;
    for(u32 d=0;d<drivers;d++)if(levels[d]>3)return 2;
    for(u32 n=0;n<nets;n++) {
        if(offsets[n]>offsets[n+1]||offsets[n+1]>drivers)return 1;
        for(u32 p=offsets[n];p<offsets[n+1];p++)if(ids[p]>=drivers)return 1;
    }
    return 0;
}
static void resolve_valid(u32 nets,const u32 *offsets,const u32 *ids,const u8 *levels,u8 *resolved,u8 *conflicts) {
    for(u32 n=0;n<nets;n++) {
        incremental_work[2]++;
        u32 mask=0;
        for(u32 p=offsets[n];p<offsets[n+1];p++) {
            incremental_work[3]++;
            u8 code=levels[ids[p]];if(code!=3)mask|=1u<<code;
        }
        u8 conflict=(mask&3)==3;
        resolved[n]=!mask?3:conflict||(mask&4)?2:(mask&1)?0:1;
        conflicts[n]=conflict;
    }
}
u32 resolve_nets(u32 nets,u32 drivers,const u32 *offsets,const u32 *ids,
                 const u8 *levels,u8 *resolved,u8 *conflicts) {
    u32 error=validate_nets(nets,drivers,offsets,ids,levels);if(error)return error;
    resolve_valid(nets,offsets,ids,levels,resolved,conflicts);return 0;
}

/* Fixed 32-word records for the owned evaluators. */
static u32 validate_operations(u32 count,const u32 *ops,u32 nets,u32 drivers,const u32 *dep_offsets,const u32 *deps,u32 dep_count) {
    if(dep_offsets[0]!=0||dep_offsets[count]!=dep_count)return 4;
    for(u32 i=0;i<count;i++) {
        if(dep_offsets[i]>dep_offsets[i+1]||dep_offsets[i+1]>dep_count)return 4;
        for(u32 p=dep_offsets[i];p<dep_offsets[i+1];p++)if(deps[p]>=nets)return 4;
        const u32 *r=ops+i*32;
        if(r[0]==1) {
            if(r[1]>1||r[2]>=r[3]||r[3]>0x1000000||r[4]>1||r[5]>=nets||r[6]>=nets||r[7]>=drivers)return 4;
            for(u32 b=0;b<24;b++)if(r[8+b]>=nets)return 4;
        }else if(r[0]==2) {
            if(r[1]>=nets||r[2]>=nets||r[3]>=drivers)return 4;
        }else if(r[0]==3) {
            if(r[1]>=nets||r[2]>1)return 4;
            for(u32 b=0;b<4;b++)if(r[3+b]>=nets||(r[2]&&r[7+b]>=nets)||r[11+b]>=drivers)return 4;
        }else if(r[0]==4) {
            if((r[1]!=0x10000&&r[1]!=0x20000&&r[1]!=0x40000&&r[1]!=0xa0000)||
                r[2]>1||r[3]>1||r[27]>0x100000||r[28]>0x100000-r[27]||
                r[11]!=4+4*((r[1]+0x1ffff)>>17)+4*r[3]||
                r[10]>=drivers||r[11]>drivers-r[10])return 4;
            for(u32 b=4;b<10;b++)if(r[b]>=nets)return 4;
            for(u32 b=12;b<27;b++)if((r[b]&0xffff)>=nets||(r[b]>>16)>=nets)return 4;
        }else return 4;
    }
    return 0;
}
static void evaluate_386dx_decoder(const u32 *r,const u8 *nets,u8 *staged) {
    u32 address=0,known=1,lanes=15;
    for(u32 bit=0;bit<30;bit++){
        const u32 pair=r[12+(bit>>1)],net=(pair>>(16*(bit&1)))&0xffff;
        const u8 level=nets[net];
        if(level>1){known=0;break;}
        address|=(u32)level<<(bit+2);
    }
    const u32 memory=nets[r[4]]==1,write=nets[r[5]]==1;
    const u32 ram=known&&memory&&address<r[1];
    const u32 text=known&&r[3]&&memory&&address>=r[27]&&address-r[27]<r[28];
    const u32 rom=known&&memory&&!write&&(address>=0xffff0000u||
        (r[2]&&address>=0xf0000&&address<0x100000));
    const u32 post=known&&address==0x80&&nets[r[4]]==0&&write&&
        nets[r[6]]==0&&nets[r[7]]==1&&nets[r[8]]==1&&nets[r[9]]==1;
    u32 output=((1u<<r[11])-16u)|(!rom)|((!(ram||text)||write)<<1)|((ram||text)<<2)|(post<<3);
    if(write){
        lanes=0;
        for(u32 bit=0;bit<4;bit++)if(nets[r[6+bit]]==0)lanes|=1u<<bit;
    }
    if(ram)output&=~(lanes<<(4+4*(address>>17)));
    if(text)output&=~(lanes<<(r[11]-4));
    for(u32 bit=0;bit<r[11];bit++)staged[r[10]+bit]=(output>>bit)&1;
}

static void evaluate_operation(const u32 *r,const u8 *nets,u8 *staged) {
    if(r[0]==1) {
        u8 mio=nets[r[5]],enable=nets[r[1]?r[6]:r[8]],out=2;
        if(mio==0||enable==1)out=1;
        else {
            u32 address=0,known=1;
            for(u32 b=0;b<24;b++){u8 bit=nets[r[8+b]];if(bit>1){known=0;break;}address|=(u32)bit<<b;}
            if(known&&mio==1&&(!r[1]||enable==0))out=!((address>=r[2]&&address<r[3])||(r[4]&&address>=0xf0000&&address<0x100000));
        }
        staged[r[7]]=out;
    }else if(r[0]==2) {
        u8 a=nets[r[1]],b=nets[r[2]];staged[r[3]]=a<2&&b<2?(a|b):2;
    }else if(r[0]==4) {
        evaluate_386dx_decoder(r,nets,staged);
    }else {
        u8 held=nets[r[1]];u32 passive=!r[2]||(nets[r[8]]==1&&nets[r[7]]==1);
        for(u32 b=0;b<4;b++)staged[r[11+b]]=held==0?nets[r[3+b]]:held==1?(passive?(b<2):nets[r[7+b]]):2;
    }
}
static u32 affected_operation(u32 i,const u32 *dep_offsets,const u32 *deps,const u8 *changed) {
    incremental_work[4]++;
    for(u32 p=dep_offsets[i];p<dep_offsets[i+1];p++){incremental_work[5]++;if(changed[deps[p]])return 1;}
    return 0;
}
void evaluate_owned_operations(u32 count,const u32 *ops,const u8 *nets,u8 *staged,
                                const u32 *dep_offsets,const u32 *deps,const u8 *changed) {
    for(u32 i=0;i<count;i++)if(affected_operation(i,dep_offsets,deps,changed))evaluate_operation(ops+i*32,nets,staged);
}
static u32 operation_output_count(const u32 *r) {
    return r[0]<=2?1:r[0]==3?4:r[11];
}
static u32 operation_output(const u32 *r,u32 index) {
    return r[0]==1?r[7]:r[0]==2?r[3]:r[0]==3?r[11+index]:r[10]+index;
}

u32 evaluate_owned_operations_sparse(u32 count,const u32 *ops,const u8 *nets,u8 *staged,
                                     const u32 *dep_offsets,const u32 *deps,const u8 *changed,
                                     u8 *queued,u32 *queue,u32 drivers) {
    u32 queued_count=0;
    for(u32 i=0;i<count;i++) {
        if(!affected_operation(i,dep_offsets,deps,changed))continue;
        const u32 *r=ops+i*32,count_outputs=operation_output_count(r);
        for(u32 j=0;j<count_outputs;j++){
            const u32 driver=operation_output(r,j);
            if(queued[driver])continue;
            if(queued_count==drivers)return 0xffffffffu;
            queued[driver]=1;queue[queued_count++]=driver;
        }
        evaluate_operation(r,nets,staged);
    }
    return queued_count;
}
u32 evaluate_owned_operations_marked_sparse(u32 count,const u32 *ops,const u8 *nets,u8 *staged,
                                            u32 *affected,u8 *queued,u32 *queue,u32 drivers) {
    u32 queued_count=0;
    for(u32 word=0;word<(count+31)/32;word++) {
        incremental_work[11]++;
        u32 bits=affected[word];affected[word]=0;
        while(bits){
            const u32 bit=__builtin_ctz(bits),i=word*32+bit;bits&=bits-1;
            if(i>=count)return 0xffffffffu;
            incremental_work[4]++;
            const u32 *r=ops+i*32,count_outputs=operation_output_count(r);
            for(u32 j=0;j<count_outputs;j++){
                const u32 driver=operation_output(r,j);
                if(queued[driver])continue;
                if(queued_count==drivers)return 0xffffffffu;
                queued[driver]=1;queue[queued_count++]=driver;
            }
            evaluate_operation(r,nets,staged);
        }
    }
    return queued_count;
}
/* Success is delta+1. High-bit results are errors; published outputs remain
 * unchanged on every error, including nonconvergence. Live drivers can change
 * during failed settling, matching the separate pending/published contract. */
static u32 settle_validated(u32 nets,u32 drivers,const u32 *offsets,const u32 *ids,u8 *levels,
                 u8 *live,u8 *live_conflicts,u32 count,const u32 *ops,u8 *staged,
                 u8 *published,u8 *published_conflicts,u32 max_deltas,
                 const u32 *dep_offsets,const u32 *deps,u32 dep_count,u8 *previous,u8 *changed_nets) {
    (void)dep_count; /* Immutable dependency bounds already admitted. */
    for(u32 delta=0;delta<max_deltas;delta++) {
        incremental_work[9]++;
        resolve_valid(nets,offsets,ids,levels,live,live_conflicts);
        for(u32 n=0;n<nets;n++){changed_nets[n]=live[n]!=previous[n];previous[n]=live[n];}
        for(u32 d=0;d<drivers;d++){incremental_work[6]++;staged[d]=levels[d];}
        evaluate_owned_operations(count,ops,live,staged,dep_offsets,deps,changed_nets);
        u32 changed=0;
        for(u32 d=0;d<drivers;d++){incremental_work[0]++;producer_work[PRODUCER_FULL_SCAN]++;
            if(staged[d]!=levels[d]){incremental_work[1]++;incremental_work[7]++;
                producer_work[PRODUCER_COUNT+PRODUCER_FULL_SCAN]++;changed=1;}levels[d]=staged[d];}
        if(!changed) {
            for(u32 n=0;n<nets;n++){incremental_work[8]++;published[n]=live[n];published_conflicts[n]=live_conflicts[n];}
            return delta+1;
        }
    }
    return 0x80000003u;
}
u32 settle_owned(u32 nets,u32 drivers,const u32 *offsets,const u32 *ids,u8 *levels,
                 u8 *live,u8 *live_conflicts,u32 count,const u32 *ops,u8 *staged,
                 u8 *published,u8 *published_conflicts,u32 max_deltas,
                 const u32 *dep_offsets,const u32 *deps,u32 dep_count,u8 *previous,u8 *changed_nets) {
    u32 error=validate_nets(nets,drivers,offsets,ids,levels);
    if(!error)error=validate_operations(count,ops,nets,drivers,dep_offsets,deps,dep_count);
    if(error)return 0x80000000u|error;
    if(!max_deltas||max_deltas>1024)return 0x80000005u;
    return settle_validated(nets,drivers,offsets,ids,levels,live,live_conflicts,count,ops,staged,published,published_conflicts,
                            max_deltas,dep_offsets,deps,dep_count,previous,changed_nets);
}
/* One private immutable graph per module instance. Only the wrapper owns this
 * arena; this is not admission for caller-mutable serialized state. Runtime
 * host/schedule inputs remain validated, and owned native writers emit 0..3. */
static const u32 *admitted_context;
static u32 admitted_mode;
extern void revoke_owned_memory_admission(void);
extern u32 admit_incremental_context(const u32*);
extern u32 settle_incremental_context(const u32*);
#define CB(i) ((u8*)(unsigned long)c[i])
#define CW(i) ((u32*)(unsigned long)c[i])
void revoke_owned_graph_admission(void){admitted_context=0;admitted_mode=0;}
u32 admit_owned_context_for_memory(const u32 *c) {
    admitted_context=0;admitted_mode=0; /* Failed re-admission revokes the old grant. */
    if(c[31]!=1&&c[31]!=4)return 0x80000006u;
    /* Refuse counts that cannot fit even as one arena-resident table before
     * dereferencing caller offsets or records. ABI 4 has tighter static-cache
     * limits, enforced by its incremental admission below. */
    if(c[0]>=OWNED_U32_LIMIT||c[1]>OWNED_U32_LIMIT||c[7]>OWNED_OPERATION_LIMIT||c[15]>OWNED_U32_LIMIT)return 0x80000007u;
    u32 error=validate_nets(c[0],c[1],CW(2),CW(3),CB(4));
    if(!error)error=validate_operations(c[7],CW(8),c[0],c[1],CW(13),CW(14),c[15]);
    if(error)return 0x80000000u|error;
    if(!c[12]||c[12]>1024)return 0x80000005u;
    if(c[31]==4&&(error=admit_incremental_context(c)))return 0x80000000u|error;
    admitted_context=c;admitted_mode=c[31];return 0;
}
u32 admit_owned_context(const u32 *c) {
    revoke_owned_memory_admission();
    return admit_owned_context_for_memory(c);
}
u32 settle_owned_context(const u32 *c) {
    if(c[31]) {
        if(admitted_context!=c||admitted_mode!=c[31])return 0x80000006u;
        if(admitted_mode==4)return settle_incremental_context(c);
        return settle_validated(c[0],c[1],CW(2),CW(3),CB(4),CB(5),CB(6),c[7],CW(8),CB(9),CB(10),CB(11),c[12],CW(13),CW(14),c[15],CB(16),CB(17));
    }
    return settle_owned(c[0],c[1],CW(2),CW(3),CB(4),CB(5),CB(6),c[7],CW(8),CB(9),CB(10),CB(11),c[12],CW(13),CW(14),c[15],CB(16),CB(17));
}
