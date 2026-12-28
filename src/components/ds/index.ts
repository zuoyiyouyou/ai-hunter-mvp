// 设计系统组件层统一出口: 页面统一从 "@/components/ds" 取组件, 不直接引用具体文件。

export { Button } from "./Button";
export type { ButtonProps, ButtonSize, ButtonVariant } from "./Button";

export { Card, CardBody, CardHeader } from "./Card";
export type { CardBodyProps, CardHeaderProps, CardProps } from "./Card";

export { Section } from "./Section";
export type { SectionProps } from "./Section";

export { PageHeader } from "./PageHeader";
export type { PageHeaderProps } from "./PageHeader";

export { StatTile } from "./StatTile";
export type { StatTileProps, StatTone } from "./StatTile";

export { Skeleton } from "./Skeleton";
export type { SkeletonProps, SkeletonVariant } from "./Skeleton";

export { Input } from "./Input";
export type { InputProps } from "./Input";

export { Select } from "./Select";
export type { SelectOption, SelectProps } from "./Select";

export { Tag } from "./Tag";
export type { TagProps, TagSize, TagTone } from "./Tag";

export { DataTable } from "./DataTable";
export type { DataTableProps } from "./DataTable";

export { Toolbar } from "./Toolbar";
export type { ToolbarProps } from "./Toolbar";

export { Tabs } from "./Tabs";
export type { TabItem, TabsProps } from "./Tabs";

export { Field } from "./Field";
export type { FieldProps } from "./Field";

export { EmptyState } from "./EmptyState";
export type { EmptyStateProps } from "./EmptyState";

export { Banner } from "./Banner";
export type { BannerProps, BannerTone } from "./Banner";

export { DescList } from "./DescList";
export type { DescItem, DescListProps } from "./DescList";
