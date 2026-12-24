/* 骗子路演 · 牌组与命题内容
 *
 * 纯数据文件，无 DOM 依赖；浏览器挂到 window.LiarCards，node 下可 require。
 * 每张命题自带一叠牌：pro（支持命题）/ con（反驳命题）/ neutral（无关干扰）。
 * 判定规则见 rules.js：牌面立场 = 非万能非无关牌的多数派，万能牌向声称方向洗白。
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory();
  else root.LiarCards = factory();
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  var TYPES = {
    data:    { icon: "<i class=ic-data></i>", name: "数据" },
    quote:   { icon: "<i class=ic-quote></i>", name: "引用" },
    image:   { icon: "<i class=ic-image></i>", name: "图片" },
    expert:  { icon: "<i class=ic-expert></i>", name: "专家" },
    counter: { icon: "<i class=ic-counter></i>", name: "反例" },
    wild:    { icon: "<i class=ic-wild></i>", name: "万能" }
  };

  var WILD_TEXT = "「研究表明」——一句放之四海皆准的空话，可充当任何证据";

  var PROPOSITIONS = [
    {
      id: "coffee",
      text: "咖啡对健康有益",
      hint: "正方晒研究和数据，反方讲个例和副作用，无关牌负责装傻。",
      cards: {
        pro: [
          { type: "data", text: "一项 10 万人、跟踪 10 年的研究：每天 2–3 杯咖啡者全因死亡率低 12%" },
          { type: "expert", text: "某三甲医院营养科主任：适量咖啡与 2 型糖尿病风险降低相关" },
          { type: "data", text: "32 项研究的荟萃分析：咖啡摄入与抑郁风险降低 8% 相关" },
          { type: "image", text: "北欧各国人均咖啡消耗量柱状图——排行榜前部，预期寿命也在前部" }
        ],
        con: [
          { type: "counter", text: "某网红医生每天 8 杯咖啡，确诊室上性心动过速，住院一周" },
          { type: "data", text: "万人问卷：高咖啡因摄入者焦虑症状检出率高 23%" },
          { type: "quote", text: "某心内科医生访谈：因咖啡心悸来挂号的病人，每年都在变多" }
        ],
        neutral: [
          { type: "data", text: "某咖啡连锁品牌年度销售额突破 120 亿" },
          { type: "image", text: "一杯拉花咖啡特写，奶泡很可爱" },
          { type: "quote", text: "某电竞选手赛后采访：打完比赛来杯咖啡，精神" }
        ]
      }
    },
    {
      id: "reading",
      text: "年轻人不爱读书了",
      hint: "注意：「不爱读纸书」和「不爱读书」是两回事——这正是可争议的空间。",
      cards: {
        pro: [
          { type: "data", text: "某出版社年报：虚构类新书品种数同比下降 22%" },
          { type: "image", text: "某市中心书店照片，现已改造成直播带货基地" },
          { type: "quote", text: "某中学语文老师说：全班「整本书阅读」作业完整交齐的，不到一半" },
          { type: "quote", text: "某读者采访：「我上次完整读完一本书，还是初中教材」" }
        ],
        con: [
          { type: "data", text: "某电商平台图书品类：18–30 岁用户 GMV 同比增长 35%" },
          { type: "image", text: "某书展开幕当天排起长队，队伍里全是年轻人" },
          { type: "expert", text: "某阅读推广协会研究员：「碎片化阅读」不等于「不阅读」，是媒介变了" }
        ],
        neutral: [
          { type: "data", text: "某电子书平台会员费降到 9.9 元/月" },
          { type: "quote", text: "某明星「每月共读一本书」话题阅读量破 2 亿" },
          { type: "image", text: "某网红图书馆打卡照，出片率很高" }
        ]
      }
    },
    {
      id: "ai-work",
      text: "AI 会让工作变少",
      hint: "效率提升 ≠ 工作变少——中间隔着 KPI、裁员和甲方。",
      cards: {
        pro: [
          { type: "data", text: "某咨询机构报告：40% 的重复性文书工作可被 AI 自动化" },
          { type: "quote", text: "某科技公司 CEO 内部信：年底让「AI 同事」承接 30% 的工单" },
          { type: "expert", text: "某劳动经济学教授：历次技术革命，最终都缩短了社会总工时" },
          { type: "image", text: "AI 自动生成本周周报，员工端着咖啡围观" }
        ],
        con: [
          { type: "counter", text: "某公司用 AI「提效」后裁员 30%，留下的人工作量翻倍" },
          { type: "data", text: "某平台接入 AI 客服后平均响应时间降 40%，满意度也降了 40%" },
          { type: "quote", text: "某程序员：「AI 写的代码，我背的锅，这不叫工作变少」" }
        ],
        neutral: [
          { type: "data", text: "某 AI 独角兽公司估值突破 26 亿美元" },
          { type: "image", text: "工厂里的机械臂，还在转" },
          { type: "quote", text: "某网友：AI 好啊，只要别让我一个人干三个人的活" }
        ]
      }
    },
    {
      id: "remote",
      text: "远程办公摧毁效率",
      hint: "会议时间、摸鱼证据、产出数据——三个战场都能打。",
      cards: {
        pro: [
          { type: "data", text: "某调研：全面远程团队的人均会议时长上升 35%" },
          { type: "quote", text: "某大公司 CFO 宣布回办公室办公：「白板是不可替代的」" },
          { type: "counter", text: "某员工在家办公两年，产出腰斩，最终承认失败" },
          { type: "image", text: "视频会议九宫格截图，其中一格人在床上" }
        ],
        con: [
          { type: "data", text: "某 1600 人、为期三年的实验：混合办公组产出高 13%，流失率低 30%" },
          { type: "expert", text: "某组织心理学教授：深度工作时间在家中平均多 27%" },
          { type: "image", text: "某公司取消办公室后，第一年省下租金 800 万" }
        ],
        neutral: [
          { type: "data", text: "某城市郊区房价因远程办公趋势上涨 5%" },
          { type: "quote", text: "某员工：「通勤才是摧毁我效率的元凶」" },
          { type: "image", text: "升降桌、咖啡、降噪耳机，一套装备" }
        ]
      }
    },
    {
      id: "shortvideo",
      text: "短视频摧毁深度思考",
      hint: "注意力数据 vs 知识传播案例——经典正反方战场。",
      cards: {
        pro: [
          { type: "data", text: "某大学实验：长期刷 15 秒短视频的受试者，持续注意力测试成绩低 22%" },
          { type: "expert", text: "某认知心理学教授：大脑习惯了高频刺激，就坐不住读长文了" },
          { type: "counter", text: "某研究生：论文读了三页开始走神，「我脑子已经习惯 3 秒一张图了」" },
          { type: "image", text: "深夜两点亮着的手机屏，照着一张没翻身的书页" }
        ],
        con: [
          { type: "data", text: "某平台知识类短视频年播放量增长 60%，弹幕讨论质量远超预期" },
          { type: "quote", text: "某博物馆账号运营者：一条 3 分钟文物故事，让年轻人排队来看展" },
          { type: "expert", text: "某传播学研究者：媒介更替不等于思考降级——印刷机当年也被骂" }
        ],
        neutral: [
          { type: "data", text: "某短视频平台日活用户突破 8 亿" },
          { type: "image", text: "手机屏幕蓝光映在脸上，凌晨 2:17" },
          { type: "quote", text: "某妈妈说：「我每天看三小时做菜教程，学得很认真」" }
        ]
      }
    },
    {
      id: "invest",
      text: "这个产品值得投资",
      hint: "万能路演命题——每个创业者都听过，每个投资人都敢质疑。",
      cards: {
        pro: [
          { type: "data", text: "PMF 验证：上线三个月，留存率 45%，行业 top 10%" },
          { type: "quote", text: "某早期投资人：「这个团队的执行力，是我今年见过最吓人的」" },
          { type: "expert", text: "某 FA 合伙人：「这个赛道年复合增速超过 40%，还在早期」" },
          { type: "image", text: "增长曲线图，标注着「 hockey stick 」拐点" }
        ],
        con: [
          { type: "counter", text: "同赛道对手刚完成 B 轮，市场预算是我们的 3 倍" },
          { type: "data", text: "单位经济模型：LTV/CAC = 1.8，回本周期超过 14 个月" },
          { type: "quote", text: "某尽调报告的风险章节，一共写了 17 条" }
        ],
        neutral: [
          { type: "data", text: "创始团队平均年龄 28 岁，全员大厂背景" },
          { type: "image", text: "办公室落地窗景观，天际线不错" },
          { type: "quote", text: "CEO 朋友圈：连续 30 天凌晨发工作照" }
        ]
      }
    },
    {
      id: "dog",
      text: "养狗能治愈社交恐惧",
      hint: "轻松局——但「狗不想出门」这个反例，谁用谁破防。",
      cards: {
        pro: [
          { type: "data", text: "某心理学期刊：宠物干预组 8 周后，社交焦虑量表评分显著下降" },
          { type: "quote", text: "某社恐博主：「自从我养了狗，下楼取快递都有人跟我搭话」" },
          { type: "expert", text: "某行为治疗师：狗是天生的社交润滑剂，比人好使" },
          { type: "image", text: "宠物公园社交示意图：两个 i 人因为一只狗聊了起来" }
        ],
        con: [
          { type: "counter", text: "某社恐兴冲冲养狗后，自己不好意思出门了，狗在家蹦了三个月" },
          { type: "data", text: "某调查：30% 的养狗主人表示遛狗社交并未增加" },
          { type: "quote", text: "某受访者：「狗也不出门，社交个什么」" }
        ],
        neutral: [
          { type: "data", text: "某城市犬只登记数量同比增长 12%" },
          { type: "image", text: "一只柯基吐着舌头" },
          { type: "quote", text: "某宠物医院前台：疫苗预约排到半个月后" }
        ]
      }
    },
    {
      id: "gapyear",
      text: "Gap year 是浪费生命",
      hint: "HR 视角 vs 长期收益视角——同一份简历，两种讲法。",
      cards: {
        pro: [
          { type: "data", text: "某招聘平台调研：6 个月空窗期简历的面试邀约率下降明显" },
          { type: "counter", text: "某 gap 归来者：岗位已经被 AI 自动化了，回来即失业" },
          { type: "quote", text: "某 HR 总监：空窗期在我们这里首先是风险信号" },
          { type: "image", text: "简历空窗处被红笔圈出的特写" }
        ],
        con: [
          { type: "data", text: "某大学跟踪：gap 一年后申上研的比例，比直接毕业高 18%" },
          { type: "expert", text: "某教育学者：间隔年不是人生中断，是认知重启" },
          { type: "quote", text: "某校友：「那一年想清楚了要什么，省下了三年弯路」" }
        ],
        neutral: [
          { type: "data", text: "某旅行平台「间隔年」专线订单同比增长 40%" },
          { type: "image", text: "一个人坐在站台长椅上，背包放在脚边" },
          { type: "quote", text: "某网友：「浪不浪费，只有做过的人知道」" }
        ]
      }
    }
  ];

  return { TYPES: TYPES, WILD_TEXT: WILD_TEXT, PROPOSITIONS: PROPOSITIONS };
});