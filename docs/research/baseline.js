async ({pcm, live}) => {
    const {splitAudio} = await import("./asr.js");
    const {guardedChunk} = await import("./guard.js");
    const {LiveSession} = await import("./live.js");
    const audio = new Float32Array(Uint8Array.from(atob(pcm), c => c.charCodeAt(0)).buffer);
    const infer = a => {
        const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
        let raw = "";
        for(let i=0;i<bytes.length;i+=8192) raw += String.fromCharCode(...bytes.subarray(i,i+8192));
        return window.predict(btoa(raw));
    };
    const opts = {language:"en",timestamps:true};
    const asr = {transcribeChunk: a => guardedChunk(infer, a, opts)};
    const start = performance.now();
    const elapsed = () => (performance.now()-start)/1000;
    if(!live){
        const rows = [];
        for(const chunk of splitAudio(audio)){
            const result = await asr.transcribeChunk(chunk.audio);
            rows.push([chunk.start,chunk.audio.length,result]);
        }
        return {rows,total:elapsed()};
    }
    let first, failure;
    const session = new LiveSession(asr,{...opts,onUpdate: ({tentative,error})=>{
        if(tentative && !first) first=elapsed();
        if(error) failure=String(error);
    }});
    session.running = true;
    for(let i=0;i<audio.length;i+=1600){
        await new Promise(r=>setTimeout(r,1000*((i+1600)/16000-elapsed())));
        session.ingest(audio.slice(i,i+1600));
    }
    const {finals} = await session.stop();
    if(failure) throw Error(failure);
    return {first,finals,total:elapsed()};
}
