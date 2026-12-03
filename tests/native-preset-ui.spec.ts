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
