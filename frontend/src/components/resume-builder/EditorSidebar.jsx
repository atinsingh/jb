import { useState } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { Bars3Icon, ChevronDownIcon, ChevronUpIcon } from '@heroicons/react/24/outline';

const sectionsList = [
    { id: 'personal', label: 'Personal Details' },
    { id: 'summary', label: 'Professional Summary' },
    { id: 'experience', label: 'Experience' },
    { id: 'education', label: 'Education' },
    { id: 'skills', label: 'Skills' },
    { id: 'projects', label: 'Projects' },
];

function SortableSection({ id, label, onClick, isActive }) {
    const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id });

    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
    };

    return (
        <div ref={setNodeRef} style={style} className="mb-2">
            <div
                className="rounded-lg overflow-hidden"
                style={{ background: 'var(--jb-a-card)', border: `1px solid ${isActive ? 'var(--jb-a-accent)' : 'var(--jb-a-line)'}` }}
            >
                <div className="flex items-center p-3 cursor-pointer" style={{ background: 'var(--jb-a-control)' }} onClick={onClick}>
                    <div {...attributes} {...listeners} className="mr-3 cursor-grab active:cursor-grabbing" style={{ color: 'var(--jb-a-ink-muted)' }}>
                        <Bars3Icon className="w-5 h-5" />
                    </div>
                    <span className="font-medium flex-1" style={{ color: 'var(--jb-a-ink-2)' }}>{label}</span>
                    {isActive ? <ChevronUpIcon className="w-4 h-4" style={{ color: 'var(--jb-a-ink-muted)' }} /> : <ChevronDownIcon className="w-4 h-4" style={{ color: 'var(--jb-a-ink-muted)' }} />}
                </div>
            </div>
        </div>
    );
}

export default function EditorSidebar({ resume, onUpdate, activeTab, setActiveTab }) {
    const [expandedSection, setExpandedSection] = useState('personal');

    // If resume doesn't have sectionsOrder, use default
    const sectionsOrder = resume?.sectionsOrder || sectionsList.map(s => s.id);

    const tabStyle = (on) => ({
        borderBottom: `2px solid ${on ? 'var(--jb-a-accent)' : 'transparent'}`,
        color: on ? 'var(--jb-a-accent)' : 'var(--jb-a-ink-muted)',
    });

    const handleSectionClick = (id) => {
        setExpandedSection(expandedSection === id ? null : id);
    };

    const handleInputChange = (section, field, value) => {
        // Generic handler for flat fields (like personal details)
        // For array fields (experience), we need specialized handlers
        if (section === 'personal' || section === 'summary') return;
        // Logic is getting complex for one file.
        // Ideally, pass update up.
    };

    return (
        <div className="flex flex-col h-full">
            {/* Tabs */}
            <div className="flex mb-4" style={{ borderBottom: '1px solid var(--jb-a-line)' }}>
                <button onClick={() => setActiveTab('content')} className="flex-1 py-3 text-sm font-medium" style={tabStyle(activeTab === 'content')}>Content</button>
                <button onClick={() => setActiveTab('design')} className="flex-1 py-3 text-sm font-medium" style={tabStyle(activeTab === 'design')}>Design</button>
                <button onClick={() => setActiveTab('settings')} className="flex-1 py-3 text-sm font-medium" style={tabStyle(activeTab === 'settings')}>Settings</button>
            </div>

            {/* Tab Content */}
            <div className="flex-1 overflow-y-auto pr-2">
                {activeTab === 'content' && (
                    <SortableContext items={sectionsOrder} strategy={verticalListSortingStrategy}>
                        {sectionsOrder.map((sectionId) => {
                            const sectionDef = sectionsList.find(s => s.id === sectionId) || { id: sectionId, label: sectionId };
                            const isActive = expandedSection === sectionId;
                            return (
                                <div key={sectionId}>
                                    <SortableSection
                                        id={sectionId}
                                        label={sectionDef.label}
                                        isActive={isActive}
                                        onClick={() => handleSectionClick(sectionId)}
                                    />
                                    {isActive && (
                                        <div className="p-4 ml-4 mb-4 space-y-4" style={{ borderLeft: '2px solid var(--jb-a-line)' }}>
                                            {/* Form Content Based on Section ID */}
                                            {sectionId === 'personal' && (
                                                <div className="space-y-3">
                                                    <input
                                                        type="text"
                                                        placeholder="Full Name"
                                                        className="w-full p-2"
                                                        style={{ border: '1px solid var(--jb-a-line-strong)', borderRadius: 8, background: 'var(--jb-a-card)', color: 'var(--jb-a-ink)' }}
                                                        value={resume?.fullName || ''}
                                                        onChange={(e) => onUpdate({ fullName: e.target.value })}
                                                    />
                                                    <input
                                                        type="email"
                                                        placeholder="Email"
                                                        className="w-full p-2"
                                                        style={{ border: '1px solid var(--jb-a-line-strong)', borderRadius: 8, background: 'var(--jb-a-card)', color: 'var(--jb-a-ink)' }}
                                                        value={resume?.email || ''}
                                                        onChange={(e) => onUpdate({ email: e.target.value })}
                                                    />
                                                    <input
                                                        type="text"
                                                        placeholder="Phone"
                                                        className="w-full p-2"
                                                        style={{ border: '1px solid var(--jb-a-line-strong)', borderRadius: 8, background: 'var(--jb-a-card)', color: 'var(--jb-a-ink)' }}
                                                        value={resume?.phone || ''}
                                                        onChange={(e) => onUpdate({ phone: e.target.value })}
                                                    />
                                                    <input
                                                        type="text"
                                                        placeholder="Location"
                                                        className="w-full p-2"
                                                        style={{ border: '1px solid var(--jb-a-line-strong)', borderRadius: 8, background: 'var(--jb-a-card)', color: 'var(--jb-a-ink)' }}
                                                        value={resume?.location || ''}
                                                        onChange={(e) => onUpdate({ location: e.target.value })}
                                                    />
                                                </div>
                                            )}
                                            {sectionId === 'summary' && (
                                                <textarea
                                                    className="w-full p-2 h-32"
                                                    style={{ border: '1px solid var(--jb-a-line-strong)', borderRadius: 8, background: 'var(--jb-a-card)', color: 'var(--jb-a-ink)' }}
                                                    placeholder="Write your professional summary..."
                                                    value={resume?.summary || ''}
                                                    onChange={(e) => onUpdate({ summary: e.target.value })}
                                                />
                                            )}
                                            {/* Placeholder for complex sections */}
                                            {(sectionId !== 'personal' && sectionId !== 'summary') && (
                                                <div className="text-sm" style={{ color: 'var(--jb-a-ink-muted)' }}>
                                                    Complex section editing (Experience, Education, etc.) would go here.
                                                    For MVP, assuming JSON update or sub-forms.
                                                    <br />
                                                    <button className="mt-2 hover:underline" style={{ color: 'var(--jb-a-accent)' }}>+ Add Item</button>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </SortableContext>
                )}

                {activeTab === 'design' && (
                    <div className="space-y-6">
                        <div>
                            <label className="block text-sm font-medium mb-2" style={{ color: 'var(--jb-a-ink-2)' }}>Template</label>
                            <div className="grid grid-cols-2 gap-2">
                                {['modern', 'classic', 'minimal'].map(t => (
                                    <div
                                        key={t}
                                        onClick={() => onUpdate({ template: t })}
                                        style={{
                                            border: `1px solid ${resume?.template === t ? 'var(--jb-a-accent)' : 'var(--jb-a-line)'}`,
                                            background: resume?.template === t ? 'var(--jb-a-tint)' : 'transparent',
                                        }}
                                        className="p-2 rounded cursor-pointer text-center capitalize"
                                    >
                                        {t}
                                    </div>
                                ))}
                            </div>
                        </div>
                        <div>
                            <label className="block text-sm font-medium mb-2" style={{ color: 'var(--jb-a-ink-2)' }}>Accent Color</label>
                            <div className="flex gap-2">
                                {['#000000', '#4f46e5', '#ca8a04', '#16a34a', '#dc2626'].map(c => (
                                    <div
                                        key={c}
                                        onClick={() => onUpdate({ theme: { ...resume?.theme, color: c } })}
                                        style={{ backgroundColor: c, boxShadow: resume?.theme?.color === c ? '0 0 0 2px var(--jb-a-stage), 0 0 0 4px var(--jb-a-ink-muted)' : 'none' }}
                                        className="w-8 h-8 rounded-full cursor-pointer"
                                    />
                                ))}
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
