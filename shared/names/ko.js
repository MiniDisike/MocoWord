
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.InkNamePacks = root.InkNamePacks || {};
    root.InkNamePacks.ko = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const A = ['modern', 'classic', 'literary'];
  const MC = ['modern', 'classic'];
  const CM = ['classic', 'modern'];
  const ML = ['modern', 'literary'];
  const CL = ['classic', 'literary'];

  const g = (n, romaja, hanja, gd, s, zh, en) => ({ n, romaja, hanja, g: gd, s, zh, en });
  const sn = (n, romaja, hanja, s, zh, en) => ({ n, romaja, hanja, s, zh, en });
  const m = (n, r, zh, en, s) => ({ n, r, zh, en, s });

  const surnames = [
    sn('김', 'Kim', '金', A, '金姓：新罗王族后裔，韩国常见姓氏。', 'Kim: from the royal house of Silla; a common Korean surname.'),
    sn('이', 'Lee', '李', A, '李姓：朝鲜半岛常见姓氏，亦为朝鲜王朝王室之姓。', 'Lee: a common surname, and the royal house of Joseon.'),
    sn('박', 'Park', '朴', A, '朴姓：新罗始祖朴赫居世之后。', 'Park: from Bak Hyeokgeose, founder of Silla.'),
    sn('최', 'Choi', '崔', A, '崔姓：庆州崔氏等望族。', 'Choi: a prominent noble clan.'),
    sn('정', 'Jung', '鄭', A, '郑姓：常见大姓。', 'Jung (Jeong): a common surname.'),
    sn('강', 'Kang', '姜', A, '姜姓。', 'Kang (Gang): written with the hanja 姜.'),
    sn('조', 'Cho', '趙', A, '赵姓。', 'Cho (Jo): written with the hanja 趙.'),
    sn('윤', 'Yoon', '尹', A, '尹姓。', 'Yoon (Yun).'),
    sn('장', 'Jang', '張', A, '张姓。', 'Jang: written with the hanja 張.'),
    sn('임', 'Lim', '林', A, '林姓。', 'Lim (Im): written with the hanja 林.'),
    sn('한', 'Han', '韓', A, '韩姓。', 'Han: written with the hanja 韓.'),
    sn('오', 'Oh', '吳', A, '吴姓。', 'Oh (O): written with the hanja 吳.'),
    sn('서', 'Seo', '徐', A, '徐姓。', 'Seo: written with the hanja 徐.'),
    sn('신', 'Shin', '申', A, '申姓。', 'Shin (Sin): written with the hanja 申.'),
    sn('권', 'Kwon', '權', A, '权姓。', 'Kwon (Gwon): written with the hanja 權.'),
    sn('황', 'Hwang', '黃', A, '黄姓。', 'Hwang: written with the hanja 黃.'),
    sn('안', 'Ahn', '安', A, '安姓。', 'Ahn (An): written with the hanja 安.'),
    sn('송', 'Song', '宋', A, '宋姓。', 'Song: written with the hanja 宋.'),
    sn('류', 'Ryu', '柳', A, '柳姓。', 'Ryu: written with the hanja 柳.'),
    sn('홍', 'Hong', '洪', A, '洪姓。', 'Hong: written with the hanja 洪.'),
    sn('전', 'Jeon', '全', A, '全姓。', 'Jeon: written with the hanja 全.'),
    sn('고', 'Ko', '高', A, '高姓。', 'Ko (Go): written with the hanja 高.'),
    sn('문', 'Moon', '文', A, '文姓。', 'Moon (Mun): written with the hanja 文.'),
    sn('양', 'Yang', '梁', A, '梁姓。', 'Yang: written with the hanja 梁.'),
    sn('손', 'Son', '孫', A, '孙姓。', 'Son: written with the hanja 孫.'),
    sn('배', 'Bae', '裵', A, '裵姓。', 'Bae: written with the hanja 裵.'),
    sn('백', 'Baek', '白', A, '白姓。', 'Baek: written with the hanja 白.'),
    sn('허', 'Heo', '許', A, '许姓。', 'Heo: written with the hanja 許.'),
    sn('유', 'Yoo', '劉', A, '刘姓。', 'Yoo (Yu): written with the hanja 劉.'),
    sn('남', 'Nam', '南', A, '南姓。', 'Nam: written with the hanja 南.'),
    sn('심', 'Sim', '沈', A, '沈姓。', 'Sim (Shim): written with the hanja 沈.'),
    sn('노', 'Noh', '盧', A, '卢姓。', 'Noh (No): written with the hanja 盧.'),
    sn('하', 'Ha', '河', A, '河姓。', 'Ha: written with the hanja 河.'),
    sn('주', 'Joo', '朱', A, '朱姓。', 'Joo (Ju): written with the hanja 朱.'),
    sn('구', 'Gu', '具', A, '具姓。', 'Gu (Koo): written with the hanja 具.'),
    sn('민', 'Min', '閔', A, '闵姓。', 'Min: written with the hanja 閔.'),
    sn('진', 'Jin', '陳', A, '陈姓。', 'Jin: written with the hanja 陳.'),
    sn('지', 'Ji', '池', A, '池姓。', 'Ji: written with the hanja 池.'),
    sn('엄', 'Uhm', '嚴', A, '严姓。', 'Uhm (Eom): written with the hanja 嚴.'),
    sn('채', 'Chae', '蔡', A, '蔡姓。', 'Chae: written with the hanja 蔡.'),
    sn('원', 'Won', '元', A, '元姓。', 'Won: written with the hanja 元.'),
    sn('천', 'Chun', '千', A, '千姓。', 'Chun (Cheon): written with the hanja 千.'),
    sn('방', 'Bang', '方', A, '方姓。', 'Bang: written with the hanja 方.'),
    sn('공', 'Kong', '孔', A, '孔姓。', 'Kong (Gong): written with the hanja 孔.'),
    sn('현', 'Hyun', '玄', A, '玄姓。', 'Hyun (Hyeon): written with the hanja 玄.'),
    sn('함', 'Ham', '咸', A, '咸姓。', 'Ham: written with the hanja 咸.'),
    sn('변', 'Byun', '卞', A, '卞姓。', 'Byun (Byeon): written with the hanja 卞.'),
    sn('염', 'Yeom', '廉', A, '廉姓。', 'Yeom: written with the hanja 廉.'),
    sn('여', 'Yeo', '呂', A, '吕姓。', 'Yeo: written with the hanja 呂.'),
    sn('추', 'Chu', '秋', A, '秋姓。', 'Chu: written with the hanja 秋.'),
    sn('도', 'Do', '都', A, '都姓。', 'Do: written with the hanja 都.'),
    sn('소', 'So', '蘇', A, '苏姓。', 'So: written with the hanja 蘇.'),
    sn('석', 'Seok', '石', A, '石姓。', 'Seok: written with the hanja 石.'),
    sn('선', 'Seon', '宣', A, '宣姓。', 'Seon: written with the hanja 宣.'),
    sn('설', 'Seol', '薛', A, '薛姓。', 'Seol: written with the hanja 薛.'),
    sn('마', 'Ma', '馬', A, '马姓。', 'Ma: written with the hanja 馬.'),
    sn('길', 'Gil', '吉', A, '吉姓。', 'Gil: written with the hanja 吉.'),
    sn('연', 'Yeon', '延', A, '延姓。', 'Yeon: written with the hanja 延.'),
    sn('위', 'Wi', '魏', A, '魏姓。', 'Wi: written with the hanja 魏.'),
    sn('표', 'Pyo', '表', A, '表姓。', 'Pyo: written with the hanja 表.'),
    sn('명', 'Myung', '明', A, '明姓。', 'Myung (Myeong): written with the hanja 明.'),
    sn('반', 'Ban', '潘', A, '潘姓。', 'Ban: written with the hanja 潘.'),
    sn('왕', 'Wang', '王', A, '王姓。', 'Wang: written with the hanja 王.'),
    sn('옥', 'Ok', '玉', A, '玉姓。', 'Ok: written with the hanja 玉.'),
    sn('육', 'Yook', '陸', A, '陆姓。', 'Yook (Yuk): written with the hanja 陸.'),
    sn('인', 'In', '印', A, '印姓。', 'In: written with the hanja 印.'),
    sn('맹', 'Maeng', '孟', A, '孟姓。', 'Maeng: written with the hanja 孟.'),
    
    sn('남궁', 'Namgung', '南宮', CL, '复姓南宮，源自古代官爵。', 'Namgung: a two-syllable surname from an ancient office.'),
    sn('선우', 'Sunwoo', '鮮于', CL, '复姓鲜于。', 'Sunwoo: a rare two-syllable surname.'),
    sn('황보', 'Hwangbo', '皇甫', CL, '复姓皇甫。', 'Hwangbo: a two-syllable surname.'),
    sn('사공', 'Sagong', '司空', CL, '复姓司空，源自古代官职。', 'Sagong: a two-syllable surname from an ancient office.'),
    sn('제갈', 'Jegal', '諸葛', CL, '复姓诸葛。', 'Jegal: a two-syllable surname.'),
    sn('독고', 'Dokgo', '獨孤', CL, '复姓独孤。', 'Dokgo: a two-syllable surname.'),
    sn('동방', 'Dongbang', '東方', CL, '复姓东方。', 'Dongbang: a two-syllable surname.'),
    sn('서문', 'Seomun', '西門', CL, '复姓西门。', 'Seomun: a two-syllable surname.'),
  ];

  const given = [
    
    g('서준', 'Seo-jun', '瑞俊', 'm', A, '瑞气与才俊；吉祥出众。', 'auspicious omen and talent.'),
    g('도윤', 'Do-yun', '道允', 'm', ML, '守道而真诚。', 'true to the way; sincere.'),
    g('시우', 'Si-woo', '時祐', 'm', ML, '承蒙天时与福佑。', 'blessed by time and fortune.'),
    g('예준', 'Ye-jun', '睿俊', 'm', ML, '睿智而才俊。', 'wise and talented.'),
    g('하준', 'Ha-jun', '夏俊', 'm', ML, '如盛夏般明朗出众。', 'bright as summer; talented.'),
    g('주원', 'Joo-won', '周元', 'm', ML, '周全圆融、持守根本。', 'thorough and principled.'),
    g('지호', 'Ji-ho', '智浩', 'm', ML, '智慧宽广。', 'wise and broad-minded.'),
    g('지후', 'Ji-hoo', '智厚', 'm', ML, '聪慧而敦厚。', 'wise and kind-hearted.'),
    g('준서', 'Jun-seo', '俊書', 'm', ML, '才俊而好学。', 'talented and studious.'),
    g('건우', 'Gun-woo', '健祐', 'm', ML, '健康强壮、蒙受福佑。', 'healthy and blessed.'),
    g('현우', 'Hyun-woo', '賢祐', 'm', MC, '贤德而受福佑。', 'virtuous and blessed.'),
    g('우진', 'Woo-jin', '宇珍', 'm', ML, '胸怀宇宙、珍贵独特。', 'broad-minded and precious.'),
    g('민준', 'Min-jun', '敏俊', 'm', ML, '机敏才俊。', 'quick-witted and talented.'),
    g('재현', 'Jae-hyun', '在賢', 'm', ML, '心存贤德。', 'dwelling in virtue.'),
    g('시윤', 'Si-yoon', '時允', 'm', ML, '顺时守信。', 'timely and sincere.'),
    g('유준', 'Yoo-jun', '裕俊', 'm', ML, '丰裕而才俊。', 'prosperous and talented.'),
    g('은우', 'Eun-woo', '恩祐', 'm', MC, '蒙恩受佑、温厚仁慈。', 'gracious and blessed.'),
    g('승현', 'Seung-hyun', '承賢', 'm', ML, '承继贤德。', 'inheriting virtue.'),
    g('태윤', 'Tae-yoon', '泰允', 'm', ML, '安泰而诚笃。', 'peaceful and sincere.'),
    g('지훈', 'Ji-hoon', '智勳', 'm', ML, '智慧与功勋。', 'wise and accomplished.'),
    g('도현', 'Do-hyun', '道賢', 'm', CL, '守道而贤。', 'virtuous and principled.'),
    g('명준', 'Myung-jun', '明俊', 'm', MC, '明亮而才俊。', 'bright and talented.'),
    g('성민', 'Sung-min', '成敏', 'm', MC, '成器而机敏。', 'accomplished and quick-witted.'),
    g('정우', 'Jung-woo', '正祐', 'm', MC, '正直而受福佑。', 'upright and blessed.'),
    g('윤호', 'Yoon-ho', '潤浩', 'm', ML, '温润宽广。', 'graceful and broad-minded.'),
    
    g('서연', 'Seo-yeon', '瑞妍', 'f', A, '祥瑞而妍丽。', 'auspicious and lovely.'),
    g('서윤', 'Seo-yoon', '瑞允', 'f', ML, '祥瑞而真诚。', 'auspicious and sincere.'),
    g('하윤', 'Ha-yoon', '夏允', 'f', ML, '如夏日般明朗真诚。', 'bright as summer; sincere.'),
    g('서아', 'Seo-ah', '瑞雅', 'f', ML, '祥瑞雅致。', 'auspicious and elegant.'),
    g('지아', 'Ji-ah', '智雅', 'f', ML, '聪慧雅致。', 'wise and elegant.'),
    g('하은', 'Ha-eun', '夏恩', 'f', ML, '夏日般的恩惠与温暖。', 'summer grace; warm and gracious.'),
    g('수아', 'Soo-ah', '秀雅', 'f', CM, '秀美雅致。', 'graceful and refined.'),
    g('유나', 'Yuna', '柔娜', 'f', ML, '温柔婀娜。', 'gentle and graceful.'),
    g('채원', 'Chae-won', '彩媛', 'f', ML, '缤纷美丽的女子。', 'colorful and lovely lady.'),
    g('다은', 'Da-eun', '多恩', 'f', ML, '恩惠丰盛。', 'abundant grace.'),
    g('예린', 'Ye-rin', '睿璘', 'f', ML, '睿智清澈，如玉生光。', 'wise and clear, luminous as jade.'),
    g('소율', 'So-yul', '昭律', 'f', ML, '明亮而有节律。', 'bright and harmonious.'),
    g('시아', 'Si-ah', '詩雅', 'f', ML, '诗意雅致。', 'poetic and elegant.'),
    g('아린', 'Ah-rin', '雅潾', 'f', ML, '雅致清澈。', 'elegant and clear.'),
    g('윤아', 'Yoon-ah', '潤雅', 'f', ML, '温润雅致。', 'graceful and refined.'),
    g('채윤', 'Chae-yoon', '彩允', 'f', ML, '缤纷而真诚。', 'colorful and sincere.'),
    g('은서', 'Eun-seo', '恩瑞', 'f', ML, '恩惠祥瑞。', 'gracious and auspicious.'),
    g('예은', 'Ye-eun', '睿恩', 'f', ML, '睿智而仁厚。', 'wise and gracious.'),
    g('다인', 'Da-in', '多仁', 'f', ML, '仁爱丰盛。', 'abundant kindness.'),
    g('나윤', 'Na-yoon', '娜允', 'f', ML, '婀娜而真诚。', 'graceful and sincere.'),
    g('지민', 'Ji-min', '智敏', 'f', A, '聪慧机敏。', 'wise and quick-witted.'),
    g('수빈', 'Soo-bin', '秀彬', 'f', CM, '秀美文雅。', 'elegant and cultivated.'),
    g('하린', 'Ha-rin', '夏潾', 'f', ML, '夏日清泉。', 'summer spring; bright and clear.'),
    g('소연', 'So-yeon', '昭妍', 'f', CM, '明媚妍丽。', 'bright and lovely.'),
    g('세아', 'Se-ah', '世雅', 'f', ML, '雅致超然。', 'elegant and refined.'),
    g('연서', 'Yeon-seo', '然瑞', 'f', ML, '自然祥瑞。', 'natural and auspicious.'),
    
    g('지우', 'Ji-woo', '智祐', 'n', ML, '聪慧而受福佑。', 'wise and blessed.'),
    g('유진', 'Yoo-jin', '裕珍', 'n', ML, '丰裕而珍贵。', 'abundant and precious.'),
    g('시온', 'Si-on', '時溫', 'n', ML, '温和从容。', 'gentle and composed.'),
    g('이안', 'Ian', '怡安', 'n', ML, '喜乐安宁。', 'joyful and peaceful.'),
  ];

  const place = {
    list: [
      m('하얀마을', 'Hayan Maeul', '白村（纯韩语“白色村庄”）。', 'White Village; a native Korean name.', ['modern', 'literary']),
      m('솔마을', 'Sol Maeul', '松村（纯韩语）。', 'Pine Village.', ['modern', 'classic']),
      m('달빛마을', 'Dalbit Maeul', '月光村。', 'Moonlight Village.', ['modern', 'literary']),
      m('구름재', 'Gureumjae', '云岭（纯韩语“云之山口”）。', 'Cloud Pass.', ['classic', 'literary']),
      m('서리재', 'Seorijae', '霜岭。', 'Frost Pass.', ['classic', 'literary']),
      m('새벽재', 'Saebyeokjae', '晓岭。', 'Dawn Pass.', ['modern', 'literary']),
      m('안개섬', 'Angaeseom', '雾岛。', 'Mist Island.', ['literary']),
      m('백로마을', 'Baengno Maeul', '白鹭村。', 'White Heron Village.', ['modern', 'classic']),
      m('한옥길', 'Hanokgil', '韩屋路。', 'Hanok Lane.', ['modern', 'classic']),
      m('서당골', 'Seodanggol', '书堂谷。', 'Village of the Old School.', ['modern', 'classic', 'literary']),
      m('청계', 'Cheonggye', '清溪：清澈的溪流。', 'Clear Stream.', ['modern', 'classic', 'literary']),
      m('백석', 'Baekseok', '白石：洁白的岩石。', 'White Rock.', ['modern', 'classic', 'literary']),
      m('송현', 'Songhyeon', '松岘：松树覆盖的山口。', 'Pine Ridge.', ['classic', 'literary']),
      m('명월', 'Myeongwol', '明月。', 'Bright Moon.', ['classic', 'literary']),
      m('학동', 'Hakdong', '鹤洞：白鹤栖居的山谷。', 'Crane Valley.', ['modern', 'classic']),
    ],
  };

  const org = {
    list: [
      m('청솔출판사', 'Cheongsol Chulpansa', '青松出版社。', 'Green Pine Publishing.', ['modern', 'classic', 'literary']),
      m('달빛서점', 'Dalbit Seojeom', '月光书店。', 'Moonlight Bookshop.', ['modern', 'literary']),
      m('한결상회', 'Hangyeol Sanghoe', '韩洁商会（“한결”为纯韩语：坚定如一）。', 'Hangyeol Trading Co.; "steadfast and true".', ['classic', 'modern']),
      m('새벽무역', 'Saebyeok Muyeok', '晓光贸易。', 'Dawn Trading Company.', ['modern']),
      m('구름재연구소', 'Gureumjae Yeonguso', '云岭研究所。', 'Cloud Pass Research Institute.', ['modern', 'literary']),
      m('백로학당', 'Baengno Hakdang', '白鹭学堂。', 'White Heron Academy.', ['classic', 'literary']),
      m('명월관', 'Myeongwolgwan', '明月馆（客栈、商号）。', 'Myeongwol House; an inn or trading house.', ['classic', 'literary']),
      m('청계서원', 'Cheonggye Seowon', '清溪书院。', 'Cheonggye Academy.', ['classic', 'literary']),
      m('은하기획', 'Eunha Gihoek', '银河企划。', 'Milky Way Planning.', ['modern']),
      m('학동의원', 'Hakdong Uiweon', '鹤洞诊所。', 'Hakdong Clinic.', ['modern', 'classic']),
      m('별빛공방', 'Byeolbit Gongbang', '星光工坊。', 'Starlight Workshop.', ['modern', 'literary']),
      m('명월상단', 'Myeongwol Sangdan', '明月商团。', 'Myeongwol Merchant Guild.', ['classic', 'literary']),
      m('청운검관', 'Cheongun Geomgwan', '青云剑馆。', 'Cheongun Sword Hall.', ['classic', 'literary']),
    ],
  };

  const item = {
    list: [
      m('월백검', 'Wolbaekgeom', '月白剑：如月色般皎洁的长剑。', 'Moon-white Sword.', ['classic', 'literary']),
      m('청풍검', 'Cheongpunggeom', '清风剑。', 'Clear Wind Sword.', ['classic', 'literary']),
      m('백설부채', 'Baekseol Buchae', '白雪扇。', 'White Snow Fan.', ['classic', 'literary']),
      m('유리등', 'Yuri Deung', '琉璃灯。', 'Glass Lantern.', ['modern', 'classic', 'literary']),
      m('은방울', 'Eunbangul', '银铃（纯韩语）。', 'Silver Bell.', ['modern', 'classic', 'literary']),
      m('달빛거울', 'Dalbit Geoul', '月光镜。', 'Moonlight Mirror.', ['modern', 'literary']),
      m('별지도', 'Byeol Jido', '星图。', 'Star Chart.', ['modern', 'literary']),
      m('묵향', 'Mukhyang', '墨香：墨锭、书卷之名。', 'Ink Fragrance; an ink stick or book name.', ['classic', 'literary']),
      m('옥피리', 'Okpiri', '玉笛。', 'Jade Flute.', ['classic', 'literary']),
      m('학의 깃', 'Hagui Git', '鹤之羽。', 'Feather of the Crane.', ['literary']),
      m('새벽종', 'Saebyeokjong', '晓钟。', 'Dawn Bell.', ['modern', 'classic', 'literary']),
      m('바람의 지도', 'Baramui Jido', '风之地图。', 'Map of Winds.', ['modern', 'literary']),
      m('청사초롱', 'Cheongsachorong', '青纱灯笼：传统青红纱灯。', 'Cheongsachorong; a traditional silk lantern.', ['modern', 'classic', 'literary']),
      m('별빛 편지', 'Byeolbit Pyeonji', '星光信笺。', 'Starlight Letter.', ['modern', 'literary']),
    ],
  };

  return {
    id: 'ko',
    nativeName: '한국어',
    styles: [
      { id: 'modern', zh: '现代', en: 'Modern' },
      { id: 'classic', zh: '古典', en: 'Classical' },
      { id: 'literary', zh: '文雅', en: 'Literary' },
    ],
    hasTemperament: false,
    styleAwareSecondary: true,
    person: { format: 'ko', surnames, given },
    place,
    org,
    item,
  };
});
