import { strict as assert } from "node:assert";
import test from "node:test";
import { indexFocus } from "./index-focus.js";

const search = "https://search.bilibili.com/all?keyword=coffee";
const notes = "https://www.xiaohongshu.com/search_result?keyword=coffee";
const video = "https://www.bilibili.com/video/BV123/?p=28";

test("card hints contain positions only, and only on the supported search lists", () => {
  for (const url of [search, notes]) {
    assert.deepEqual(indexFocus(url,"第六条和第七条分别是谁发的？"),{cardRows:[6,7]});
    assert.deepEqual(indexFocus(url,"第八和第九篇哪个赞更多？"),{cardRows:[8,9]});
    assert.deepEqual(indexFocus(url,"第10条的标题和作者"),{cardRows:[10]});
    for (const q of ["第 5 条是谁发的","第十一条是谁发的","第11条的标题","第7条评论的作者","只看前两条，谁的赞多","不用读第七条的标题","翻译「第六条是谁发的」","第6条、第7条、第8条的作者","第8条的正文讲了什么","帮我找一下咖啡相关的标题"]) {
      assert.equal(indexFocus(url,q),undefined,q);
    }
  }
  for (const url of ["https://www.xiaohongshu.com/explore","https://space.bilibili.com/123/favlist","https://www.bilibili.com/v/music","https://v.flomoapp.com/mine","https://x.com/home","https://github.com/user/repo",video]) {
    assert.equal(indexFocus(url,"第九条是谁发的？"),undefined,url);
  }
});

test("only an unambiguous relative episode question selects the next part",()=>{
  for(const q of ["下一集叫什么？","下一 P 的标题、时长是什么？","紧接着的那一讲叫什么？"])assert.deepEqual(indexFocus(video,q),{nextPart:true});
  for(const q of ["下一步怎么做","下一条视频是谁发的","第十集的下一集叫什么","P2 的下一集","不要看下一 P","只看字幕","翻译“下一集”","下一集的评论里谁说了这句话？"])assert.equal(indexFocus(video,q),undefined,q);
});
