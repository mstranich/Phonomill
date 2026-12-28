export const LANGUAGES = ["ar","de","el","en","es","fr","it","ja","ko","nl","pl","pt","vi","zh"];
export const VOICE_KEY = "voice";

export async function api(path, data, method = data ? "POST" : "GET") {
    const headers = {"X-Phonomill":"1"};
    let body = data;
    if (data && !ArrayBuffer.isView(data)) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(data);
    }
    const response = await fetch("/api/"+path,{method,body,headers});
    if (!response.ok) throw Error((await response.json().catch(()=>null))?.detail || response.statusText);
    return response.json();
}

function key(url) {
    const path = new URL(url,location.origin).pathname.split("/").filter(Boolean);
    return path[0]==="models" ? path[1] : path[0];
}

export async function storedModels(dirs) {
    const all = await api("models"), out = {};
    for (const [id,url] of Object.entries(dirs)) {
        const item = all[key(url)];
        if (item?.have === item?.size && item) out[id] = item.size;
        if (id==="tr") out[id] = Object.entries(all).reduce((n,[k,v])=>n+(/^[a-z]+-[a-z]+$/.test(k)?v.have:0),0);
    }
    return out;
}

export const deleteStoredModel = url => api("models/"+key(url),undefined,"DELETE");
export const modelSize = async url => (await api("models"))[key(url)].size;
export const modelDownload = async url => {
    const item = (await api("models"))[key(url)];
    return item.size-item.have;
};

export async function install(id, progress) {
    const r = await fetch("/api/models/"+encodeURIComponent(id),{method:"POST",headers:{"X-Phonomill":"1"}});
    if (!r.ok) throw Error("Cannot install "+id);
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    for (;;) {
        const {done,value} = await reader.read();
        if (done) break;
        const lines = (pending+value).split("\n");
        pending = lines.pop();
        for (const line of lines) {
            const item = JSON.parse(line);
            if (item.error) throw Error(item.error);
            progress?.(item.got,item.total);
        }
    }
}
export const fetchModel = (url,opts,progress) => install(key(url),progress);
export const fetchCached = fetchModel;
