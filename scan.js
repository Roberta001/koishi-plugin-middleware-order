const fs = require('fs');
const path = require('path');

// ================= 配置区域 =================

// 1. 指定要扫描的根目录 ('.' 代表当前目录，也可以写绝对路径)
const TARGET_DIR = 'D:\\my-video\\src'; 

// 2. 指定输出的 Markdown 文件名
const OUTPUT_FILE = 'project_code_summary.md';

// 3. 要忽略的目录 (防止扫描巨大文件夹或版本控制文件夹)
const IGNORE_DIRS = [
    'node_modules', 
    '.git', 
    '.idea', 
    '.vscode', 
    'dist', 
    'build', 
    'coverage',
    'output',
];

// 4. 要忽略的文件后缀 (二进制文件、图片等)
const IGNORE_EXTS = [
    '.png', '.jpg', '.jpeg', '.gif', '.ico', '.svg', 
    '.exe', '.dll', '.bin', '.so', '.dylib', '.class', '.jar',
    '.pdf', '.zip', '.tar', '.gz', '.7z', '.rar',
    '.mp3', '.mp4', '.avi', '.mov',
    '.DS_Store', // Mac 系统文件
    '.lock', // lock 文件通常不需要阅读
    '.log'   // 日志文件
];

// ===========================================

const outputFilePath = path.resolve(TARGET_DIR, OUTPUT_FILE);

// 清空或创建输出文件
fs.writeFileSync(outputFilePath, `# Project Code Summary\n\nGenerated at: ${new Date().toLocaleString()}\n\n`);

/**
 * 递归遍历目录
 * @param {string} currentPath 当前遍历的路径
 */
function traverseDirectory(currentPath) {
    let files;
    try {
        files = fs.readdirSync(currentPath);
    } catch (err) {
        console.warn(`无法读取目录: ${currentPath} - ${err.message}`);
        return;
    }

    files.forEach(file => {
        const fullPath = path.join(currentPath, file);
        
        // 避免读取输出文件自身，造成无限循环
        if (path.resolve(fullPath) === outputFilePath) return;

        let stats;
        try {
            stats = fs.statSync(fullPath);
        } catch (err) {
            console.warn(`无法获取文件状态: ${fullPath}`);
            return;
        }

        if (stats.isDirectory()) {
            // 如果是目录，且不在忽略列表中，则递归
            if (!IGNORE_DIRS.includes(file)) {
                traverseDirectory(fullPath);
            }
        } else if (stats.isFile()) {
            // 如果是文件，检查后缀
            const ext = path.extname(file).toLowerCase();
            
            if (!IGNORE_EXTS.includes(ext)) {
                appendFileToMarkdown(fullPath, ext);
            }
        }
    });
}

/**
 * 读取文件内容并追加到 Markdown 文件
 * @param {string} filePath 文件绝对路径
 * @param {string} ext 文件后缀
 */
function appendFileToMarkdown(filePath, ext) {
    try {
        // 读取文件内容
        const content = fs.readFileSync(filePath, 'utf8');
        
        // 获取相对于根目录的路径，用于展示
        const relativePath = path.relative(TARGET_DIR, filePath);
        
        // 去掉后缀的点，用于 markdown 代码块语法 (例如 .js -> js)
        const lang = ext.replace('.', '') || 'text';

        // 构造 Markdown 格式
        // 使用四个反引号以防代码内容中含有三个反引号导致格式错乱，
        // 或者简单地替换内容中的 ``` 为 ` ` ` (视情况而定，这里采用标准包裹)
        const mdContent = `
## File: ${relativePath}

\`\`\`${lang}
${content}
\`\`\`

---
`;
        
        // 追加写入文件
        fs.appendFileSync(outputFilePath, mdContent);
        console.log(`已处理: ${relativePath}`);

    } catch (err) {
        console.error(`读取文件失败: ${filePath} - ${err.message}`);
    }
}

console.log('开始扫描...');
traverseDirectory(TARGET_DIR);
console.log('------------------------------------------------');
console.log(`任务完成！文件已生成: ${OUTPUT_FILE}`);