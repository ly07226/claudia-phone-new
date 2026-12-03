import {test,expect} from '@playwright/test';
import {isolatedApp} from './backupBrowser';
for(const width of [390,430])test(`原生预设管理保存、导入导出、开关和窄屏 ${width}`,async({page})=>{
 await page.setViewportSize({width,height:844});await isolatedApp(page,'native-preset-ui-'+width);
 await page.evaluate(async()=>{
  const {mount}=await import('/tests/nativePresetHarness.tsx');
  const host=document.createElement('div');host.id='preset-test';host.style.cssText='position:fixed;inset:0;background:white;overflow:auto;z-index:9999';document.body.append(host);
  mount(host);
 });
 const panel=page.getByRole('region',{name:'提示词预设'});await expect(panel).toBeVisible();await expect(panel).not.toContainText('Float');
 await page.getByRole('button',{name:'新建预设',exact:true}).click();await expect(page.getByRole('textbox',{name:'预设名称',exact:true})).toHaveValue('自定义预设');
 await page.getByRole('textbox',{name:'预设名称',exact:true}).fill('玩家测试预设');await page.getByRole('button',{name:'导出预设',exact:true}).click();await expect(page.getByRole('textbox',{name:'预设 JSON',exact:true})).toHaveValue(/玩家测试预设/);
 await page.getByRole('textbox',{name:'预设 JSON',exact:true}).fill(JSON.stringify({name:'导入样例',prompts:[{identifier:'charDescription',name:'角色人设',marker:true,enabled:true,injection_depth:0},{identifier:'shortTermMemory',name:'历史',marker:true,enabled:true,injection_depth:0}]}));
 await page.getByRole('button',{name:'导入预设',exact:true}).click();await expect(page.getByRole('textbox',{name:'预设名称',exact:true})).toHaveValue('导入样例');
 await page.getByRole('checkbox',{name:'启用 角色人设',exact:true}).uncheck();await expect(page.getByRole('checkbox',{name:'启用 角色人设',exact:true})).not.toBeChecked();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 const saved=await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('claudia:float:presets:')).flatMap(k=>JSON.parse(localStorage.getItem(k)!)));
 await page.screenshot({path:`/workspace/scratch/native-preset-${width}.png`,fullPage:true});expect(saved.some((p:any)=>p.name==='玩家测试预设')).toBe(true);expect(saved.find((p:any)=>p.name==='导入样例').prompt_order.find((o:any)=>o.identifier==='charDescription').enabled).toBe(false);
});
test('实际桌面设置入口：世界书新增、编辑、启停和原生导出仍可操作',async({page})=>{
 await isolatedApp(page,'native-worldbook-ui-'+crypto.randomUUID());
 await page.getByRole('button',{name:'桌面第2页',exact:true}).click();
 await page.getByRole('button',{name:'设置',exact:true}).click();
 await page.getByRole('button',{name:'世界书 / Lorebook',exact:true}).click();
 await page.getByRole('button',{name:'新建世界书',exact:true}).click();await page.getByLabel('世界书名称',{exact:true}).fill('原生融合验收');await page.getByLabel('全局世界书').check();await page.getByRole('button',{name:'保存世界书',exact:true}).click();
 await page.getByRole('button',{name:'展开世界书 原生融合验收',exact:true}).click();await page.getByRole('button',{name:'新增条目',exact:true}).click();await page.getByLabel('条目名称',{exact:true}).fill('旧格式保留');await page.getByLabel('条目关键词',{exact:true}).fill('命中词');await page.getByLabel('条目内容',{exact:true}).fill('原始正文不改写');await page.getByLabel('条目激活方式').selectOption('constant');await page.getByRole('button',{name:'保存条目',exact:true}).click();
 await expect(page.getByRole('heading',{name:'旧格式保留',exact:true})).toBeVisible();const sw=page.getByRole('switch',{name:'条目「旧格式保留」启用',exact:true});await sw.click();await expect(sw).toHaveAttribute('aria-checked','false');await sw.click();await expect(sw).toHaveAttribute('aria-checked','true');await page.getByRole('button',{name:'导出为 Claudia Phone JSON',exact:true}).click();await expect(page.getByRole('link',{name:'下载 JSON 文件',exact:true})).toBeVisible();
 const saved=await page.evaluate(async()=>{const {db}=await import('/src/store.ts');return (await db.loreEntries.toArray())[0];});expect(saved.content).toBe('原始正文不改写');expect(saved.primaryKeys).toEqual(['命中词']);expect(saved.constant).toBe(true);
});
