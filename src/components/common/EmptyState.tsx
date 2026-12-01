import React from "react";
import { LucideIcon } from "lucide-react";

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon: Icon,
  title,
  description,
  actionLabel,
  onAction,
  className = ""
}) => {
  return (
    <div className={`py-10 px-4 text-center flex flex-col items-center justify-center space-y-2 ${className}`}>
      <Icon className="w-5 h-5 text-[#6B7280] stroke-[1.75]" />
      <h4 className="font-semibold text-[#111827] text-[15px]">{title}</h4>
      <p className="text-[13px] text-[#4B5563] max-w-sm leading-relaxed">{description}</p>
      {actionLabel && onAction && (
        <button
          onClick={onAction}
          className="mt-2 px-3.5 py-2 bg-[#063b30] hover:bg-[#042d24] text-white text-[13px] font-semibold rounded-[6px] cursor-pointer"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
};
