/** 場勘照片與設計流程：測試照片是合成 JPEG header fixture，沒有外部服務或真人資料。 */
const jpeg=(seed,w=1280,h=960)=>Buffer.from([255,216,255,224,0,6,65,66,67,seed&255,255,192,0,17,8,h>>8,h&255,w>>8,w&255,3,1,17,0,2,17,0,3,17,0,255,217]).toString('base64');
module.exports=(test,{assert})=>{
 const make=(call,type='室內',event_type='會議')=>{const p=call('hazel','project.create',{record:{name:'測試會議'+type}}).project;return call('hazel','survey.create',{project_id:p.id,record:{survey_date:'2027-01-01',location:'測試廳',venue_setting:type,event_type}});};
 const fill=(call,s)=>{const st=call('hazel','survey.photoStatus',{id:s.id});st.slots.forEach((x,i)=>call('hazel','survey.uploadPhoto',{id:s.id,slot:x.id,base64:jpeg(i+1),file_name:'sample.jpg'}));return call('hazel','survey.photoStatus',{id:s.id});};
 test('[場勘照片] 室內、室外角度分開，缺漏即時列；拒絕偽裝照片、低解析度、無效slot、相同照片跨角度，重送不重複，補拍保留版本',({call,docs})=>{
   const s=make(call),other=make(call,'室外','園遊會');
   let st=call('hazel','survey.photoStatus',{id:s.id});let ext=call('hazel','survey.photoStatus',{id:other.id});
   assert.equal(st.required,13);assert(st.missing.some(x=>x.id==='p3-front')&&st.missing.some(x=>x.id==='p3-back'));
   assert(!ext.slots.some(x=>x.id==='p5')&&ext.slots.some(x=>x.id==='po1')&&ext.slots.some(x=>x.id==='exhibit'));
   assert.throws(()=>call('pt1','survey.photoStatus',{id:s.id}));
   assert.throws(()=>call('hazel','survey.uploadPhoto',{id:s.id,slot:'p1',base64:Buffer.from('not a jpeg with long data').toString('base64')}),/JPEG/);
   assert.throws(()=>call('hazel','survey.uploadPhoto',{id:s.id,slot:'p1',base64:jpeg(1,320,240)}),/1024/);
   assert.throws(()=>call('hazel','survey.uploadPhoto',{id:s.id,slot:'unknown',base64:jpeg(1)}),/必拍/);
   st=call('hazel','survey.uploadPhoto',{id:s.id,slot:'p1',base64:jpeg(1),file_name:'demo.jpg'});
   assert.equal(st.uploaded,1);assert.equal(st.missing.length,st.required-1);
   assert.equal(docs.length,1);const photo=st.slots.find(x=>x.id==='p1').photo;
   assert(!('doc_id' in photo));assert(!('sha' in photo));
   st=call('hazel','survey.uploadPhoto',{id:s.id,slot:'p1',base64:jpeg(1)});assert.equal(st.slots.find(x=>x.id==='p1').photo.id,photo.id);assert.equal(docs.length,1);
   assert.throws(()=>call('amy','survey.uploadPhoto',{id:s.id,slot:'p2',base64:jpeg(1)}),/另一必拍/);
   assert.throws(()=>call('amy','survey.getPhoto',{id:other.id,photo_id:photo.id}),/找不到/);
   const got=call('amy','survey.getPhoto',{id:s.id,photo_id:photo.id});assert.equal(got.base64,jpeg(1));
   st=call('amy','survey.uploadPhoto',{id:s.id,slot:'p1',base64:jpeg(77)});assert.equal(st.uploaded,1);assert.notEqual(st.slots.find(x=>x.id==='p1').photo.id,photo.id);
   assert.throws(()=>call('hazel','survey.getPhoto',{id:s.id,photo_id:photo.id}),/找不到/);
   assert.equal(docs.length,1);assert.equal(call('hazel','survey.photoStatus',{id:other.id}).uploaded,0);
 });
 test('[場勘照片] 缺照禁止完成與進入設計；齊照後仍要求量測；使用既有Claude視覺並連案、記錄AI任務',({call,properties,aiCalls,app})=>{
    const s=make(call);const close=()=>call('hazel','survey.update',{id:s.id,expectedUpdatedAt:call('hazel','survey.get',{id:s.id}).survey.updated_at,patch:{status:'已完成'}});
    assert.throws(close,/照片不足/);assert.throws(()=>call('hazel','survey.spaceDesign',{id:s.id}),/照片尚不足/);
    call('hazel','survey.setCheck',{id:s.id,key:'p3',value:{state:'ok'}});
    assert.equal(call('hazel','survey.photoStatus',{id:s.id}).uploaded,0);
    const st=fill(call,s);assert(st.ready);assert.equal(st.missing.length,0);
    assert.throws(()=>call('hazel','survey.spaceDesign',{id:s.id}),/量測/);
    call('hazel','survey.setCheck',{id:s.id,key:'m1',value:{state:'ok',note:'2000×1500 cm'}});
    call('hazel','survey.setCheck',{id:s.id,key:'m2',value:{state:'ok',note:'400 cm'}});
    properties.ANTHROPIC_API_KEY='test-key';
    const r=call('hazel','survey.spaceDesign',{id:s.id,extra:'測試設計'});
    assert.equal(r.photo_count,st.required);assert(r.jobId);assert.equal(aiCalls.length,1);
    assert.equal(aiCalls[0].body.messages[0].content.filter(c=>c.type==='image').length,st.required);
    assert.match(aiCalls[0].body.messages[0].content.at(-1).text,/2000/);assert.match(aiCalls[0].body.system,/不得捏造/);
    const latest=call('hazel','survey.spaceDesignLatest',{id:s.id});assert.equal(latest.jobId,r.jobId);assert.equal(latest.stale,false);
    call('hazel','survey.setCheck',{id:s.id,key:'m2',value:{note:'390 cm'}});assert.equal(call('hazel','survey.spaceDesignLatest',{id:s.id}).stale,true);
    assert.equal(close().status,'已完成');
 });
};
