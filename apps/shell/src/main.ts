import { createApp } from 'vue'
import App from './App.vue'
import './styles/main.css'
import './admin/admin.css'
import { initRouter } from './core/router.js'

initRouter()
createApp(App).mount('#app')
