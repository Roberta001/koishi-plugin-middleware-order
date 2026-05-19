import { Context } from '@koishijs/client'
import Page from './page.vue'

export default (ctx: Context) => {
  ctx.page({
    name: '中间件排序',
    path: '/middleware-order',
    authority: 3,
    // 只有拿到 middlewareOrder 数据后才能访问页面
    fields: ['middlewareOrder'],
    component: Page,
  })
}
