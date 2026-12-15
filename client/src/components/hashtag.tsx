import { useLocation } from "wouter"
import { useState, useEffect } from "react"
import { useTranslation } from "react-i18next"

export function HashTag({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
    const { t } = useTranslation()
    const [_, setLocation] = useLocation()
    const [isHovered, setIsHovered] = useState(false)
    const [isVisible, setIsVisible] = useState(false)

    useEffect(() => {
        // 添加进入动画效果
        const timer = setTimeout(() => setIsVisible(true), 100);
        return () => clearTimeout(timer);
    }, []);
    
    // 根据标签名称生成一致但不同的鲜艳颜色（与TagCloud保持一致）
    const getTagColor = (tagName: string) => {
        const colors = [
            'bg-red-700 text-white hover:bg-red-800',
            'bg-emerald-700 text-white hover:bg-emerald-800',
            'bg-yellow-700 text-white hover:bg-yellow-800',
            'bg-blue-700 text-white hover:bg-blue-800',
            'bg-purple-700 text-white hover:bg-purple-800',
            'bg-pink-700 text-white hover:bg-pink-800',
            'bg-indigo-700 text-white hover:bg-indigo-800',
            'bg-teal-700 text-white hover:bg-teal-800',
            'bg-orange-700 text-white hover:bg-orange-800',
            'bg-cyan-700 text-white hover:bg-cyan-800',
        ];

        // 使用标签名生成哈希值来选择颜色
        let hash = 0;
        for (let i = 0; i < tagName.length; i++) {
            hash = ((hash << 5) - hash) + tagName.charCodeAt(i);
            hash = hash & hash; // 转换为32位整数
        }

        const colorIndex = Math.abs(hash) % colors.length;
        return colors[colorIndex];
    };
    
    const tagColor = getTagColor(name);

    const handleClick = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation(); // 防止事件冒泡到父元素
        
        // 添加点击反馈
        const button = e.currentTarget as HTMLButtonElement;
        button.classList.add('scale-95');
        setTimeout(() => {
            button.classList.remove('scale-95');
            setLocation(`/hashtag/${encodeURIComponent(name)}`); // 特殊字符标签（C#、a/b、?）必须编码
        }, 150);
    };
    
    // 标签名过长时截断显示 - 移动端更短
    const isMobile = window.innerWidth < 640;
    const maxLength = isMobile ? 8 : 12;
    const truncateLength = isMobile ? 6 : 10;
    const displayName = name.length > maxLength ? `${name.substring(0, truncateLength)}...` : name;
    
    return (
        <button
            onClick={handleClick}
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            onFocus={() => setIsHovered(true)}
            onBlur={() => setIsHovered(false)}
            className={`inline-flex items-center ${size === 'sm'
                ? 'h-6 gap-0.5 px-1.5 rounded-md text-[11px] leading-none'
                : 'gap-1 sm:gap-1.5 px-2 sm:px-3 py-1 sm:py-1.5 [@media(pointer:coarse)]:min-h-[40px] rounded-lg text-xs sm:text-sm'} font-medium max-w-full
                transition-all duration-200 hover:scale-105 shadow-sm hover:shadow-md transform
                ${tagColor}
                ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-1'}
                active:scale-95 focus:outline-none focus:ring-2 focus:ring-white/50`}
            aria-label={t("hashtag.aria_label", { name })}
            title={t("hashtag.view_title", { name })}
            role="link"
        >
            <i className={`ri-price-tag-3-line opacity-80 shrink-0 ${size === 'sm' ? 'text-[10px]' : 'text-xs'}`}></i>
            <span className="truncate">{displayName}</span>
        </button>
    )
}